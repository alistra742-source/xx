/**
 * Discord slash bot.
 *
 * Commands:
 *   /say <message>                              bot owner / owner role only, posted as the bot
 *   /supportpanel [highlighted_message] [message]
 *   /ticketpanel  [highlighted_message] [message]
 *   /supportcategory [category]                 category new tickets are created in
 *
 * Railway: runs an HTTP health endpoint for the platform healthcheck and
 * connects to the Discord gateway. BOT_TOKEN comes from the environment.
 */
import http from 'node:http';
import { ChannelType, Client, Events, GatewayIntentBits, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import {
  CLOSE_TICKET_BUTTON,
  CREATE_TICKET_BUTTON,
  EPHEMERAL,
  OWNER_ROLE_ID,
  buildPanelPayload,
  buildTicketWelcomeRow,
  canCloseTicket,
  commandData,
  commandNames,
  findOpenTicket,
  isPanelKind,
  ticketChannelName,
  ticketTopic,
  ticketWelcomeContent,
} from './commands.js';

const {
  BOT_TOKEN,
  SUPPORT_CATEGORY_ID = '',
  PORT = '8080',
} = process.env;

const DEFAULT_CATEGORY = 'Support';
/** Remember recent ticket creations so a double click reuses the same channel. */
const CREATE_TTL_MS = 2 * 60 * 1000;

if (!BOT_TOKEN) {
  console.error('[fatal] BOT_TOKEN is not set. Add it to the environment (Railway -> Variables).');
  process.exit(1);
}

let supportCategoryId = SUPPORT_CATEGORY_ID;

/** Runtime state shared by the handlers. */
const state = {
  get supportCategoryId() {
    return supportCategoryId;
  },
  set supportCategoryId(value) {
    supportCategoryId = value;
  },
  client: null,
  /** `${guildId}:${userId}` -> { channelId, at } of the last created ticket. */
  recent: new Map(),
};

const client = new Client({
  // Guilds is enough for slash commands, channels and members.
  intents: [GatewayIntentBits.Guilds],
});
state.client = client;

const log = (...args) => console.log(new Date().toISOString(), ...args);
const logError = (where, error) => console.error(new Date().toISOString(), `[${where}]`, error);

// ---------------------------------------------------------------------------
// Startup helpers
// ---------------------------------------------------------------------------

async function ensureSupportCategory(guild) {
  if (supportCategoryId) {
    const existing = guild.channels.cache.get(supportCategoryId);
    if (existing && existing.type === ChannelType.GuildCategory) return existing;
    log(`[setup] configured SUPPORT_CATEGORY_ID ${supportCategoryId} is not a category in ${guild.name}`);
    supportCategoryId = '';
  }

  const named = guild.channels.cache.find(
    (channel) => channel.type === ChannelType.GuildCategory && channel.name.toLowerCase() === DEFAULT_CATEGORY.toLowerCase(),
  );
  if (named) {
    supportCategoryId = named.id;
    log(`[setup] using existing category "${named.name}" (${named.id})`);
    return named;
  }

  try {
    const created = await guild.channels.create({ name: DEFAULT_CATEGORY, type: ChannelType.GuildCategory });
    supportCategoryId = created.id;
    log(`[setup] created category "${created.name}" (${created.id})`);
    return created;
  } catch (error) {
    logError('setup:category', error);
    return null;
  }
}

async function registerCommands() {
  // Guild commands apply instantly; this only touches guilds that already
  // exist at boot, so an invite that arrives later is handled in guildCreate.
  const body = commandData;
  for (const guild of client.guilds.cache.values()) {
    try {
      await guild.commands.set(body);
      log(`[setup] registered ${body.length} commands in ${guild.name}`);
    } catch (error) {
      logError(`setup:commands:${guild.id}`, error);
    }
  }
}

client.once(Events.ClientReady, async (ready) => {
  log(`[ready] logged in as ${ready.user.tag} (${ready.user.id})`);
  await ensureSupportCategoryForAllGuilds();
  await registerCommands();
});

async function ensureSupportCategoryForAllGuilds() {
  for (const guild of client.guilds.cache.values()) {
    await ensureSupportCategory(guild);
  }
}

client.on(Events.GuildCreate, async (guild) => {
  log(`[guild] joined ${guild.name} (${guild.id})`);
  await ensureSupportCategory(guild);
  try {
    await guild.commands.set(commandData);
  } catch (error) {
    logError(`guild:commands:${guild.id}`, error);
  }
});

// ---------------------------------------------------------------------------
// Interaction handling
// ---------------------------------------------------------------------------

const isOwner = (interaction) => {
  if (OWNER_ROLE_ID && interaction.member?.roles?.cache?.has(OWNER_ROLE_ID)) return true;
  if (interaction.guild?.ownerId && interaction.guild.ownerId === interaction.user.id) return true;
  return false;
};

async function withErrorReply(interaction, where, handler) {
  try {
    await handler();
  } catch (error) {
    logError(where, error);
    const message = 'Something went wrong while running that command.';
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ content: message, flags: EPHEMERAL });
      } else {
        await interaction.reply({ content: message, flags: EPHEMERAL });
      }
    } catch (replyError) {
      logError(`${where}:reply`, replyError);
    }
  }
}

client.on(Events.InteractionCreate, (interaction) => {
  if (interaction.isChatInputCommand()) {
    return withErrorReply(interaction, `command:${interaction.commandName}`, () => handleCommand(interaction));
  }
  if (interaction.isButton()) {
    return withErrorReply(interaction, `button:${interaction.customId}`, () => handleButton(interaction));
  }
  return undefined;
});

async function handleCommand(interaction) {
  if (!interaction.inGuild() || !interaction.guild) {
    await interaction.reply({ content: 'This command only works inside a server.', flags: EPHEMERAL });
    return;
  }
  if (!commandNames.includes(interaction.commandName)) return;

  switch (interaction.commandName) {
    case 'say':
      await handleSay(interaction);
      return;
    case 'supportpanel':
    case 'ticketpanel':
      await handlePanel(interaction);
      return;
    case 'supportcategory':
      await handleSupportCategory(interaction);
      return;
    default:
  }
}

async function handleSay(interaction) {
  if (!isOwner(interaction)) {
    await interaction.reply({ content: 'Only the bot owner can use this command.', flags: EPHEMERAL });
    return;
  }

  const text = interaction.options.getString('message', true);
  await interaction.deferReply({ flags: EPHEMERAL });

  const channel = interaction.channel;
  const me = interaction.guild.members.me;
  if (!channel || !channel.isTextBased() || channel.isDMBased()) {
    await interaction.editReply({ content: 'I cannot send messages in this channel.' });
    return;
  }
  if (me && !channel.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages)) {
    await interaction.editReply({ content: `I need the **Send Messages** permission in <#${channel.id}>.` });
    return;
  }

  await channel.send({ content: text.slice(0, 2000), allowedMentions: { parse: [] } });
  await interaction.editReply({ content: 'Message sent.' });
}

async function handlePanel(interaction) {
  // Posting a panel requires Manage Server; the reply is ephemeral so the
  // panel itself is the only visible outcome.
  const perms = interaction.memberPermissions ?? new PermissionsBitField();
  if (!perms.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: 'You need the **Manage Server** permission to post panels.', flags: EPHEMERAL });
    return;
  }

  const kind = interaction.commandName;
  if (!isPanelKind(kind)) return;

  const payload = buildPanelPayload(
    kind,
    interaction.options.getString('highlighted_message'),
    interaction.options.getString('message'),
  );

  const me = interaction.guild.members.me;
  if (me && !interaction.channel.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages)) {
    await interaction.reply({ content: 'I need the **Send Messages** permission here.', flags: EPHEMERAL });
    return;
  }

  await interaction.deferReply({ flags: EPHEMERAL });
  await interaction.channel.send(payload);
  await interaction.editReply({ content: 'Panel posted.' });
}

async function handleSupportCategory(interaction) {
  const chosen = interaction.options.getChannel('category');

  if (!chosen) {
    const current = supportCategoryId ? `<#${supportCategoryId}>` : '_not set (will use/create "Support")_';
    await interaction.reply({ content: `Current support category: ${current}`, flags: EPHEMERAL });
    return;
  }
  if (chosen.type !== ChannelType.GuildCategory) {
    await interaction.reply({ content: 'That is not a category. Pick a category channel.', flags: EPHEMERAL });
    return;
  }

  supportCategoryId = chosen.id;
  log(`[config] support category set to ${chosen.name} (${chosen.id}) by ${interaction.user.tag}`);
  await interaction.reply({
    content: `New tickets will be created in **${chosen.name}** (<#${chosen.id}>).`,
    flags: EPHEMERAL,
  });
}

// ---------------------------------------------------------------------------
// Ticket creation
// ---------------------------------------------------------------------------

async function resolveCategory(guild) {
  if (supportCategoryId) {
    const cached = guild.channels.cache.get(supportCategoryId);
    if (cached && cached.type === ChannelType.GuildCategory) return cached;
    try {
      const fetched = await guild.channels.fetch(supportCategoryId);
      if (fetched && fetched.type === ChannelType.GuildCategory) return fetched;
    } catch {
      // Unknown id (deleted category): fall through and recreate the default.
    }
  }
  return ensureSupportCategory(guild);
}

/** Turns Discord's channel-create failure into a message that says what to fix. */
function explainChannelCreateError(error) {
  switch (error?.code) {
    case 50013:
      return 'I am missing permissions to create the ticket channel. I need **Manage Channels** (and **View Channel** on the support category).';
    case 50035:
      return 'Discord rejected the ticket settings. Please try again in a moment.';
    case 30013:
      return 'This server has reached the maximum number of channels.';
    default:
      return 'I could not create the ticket channel. Check my **Manage Channels** permission on the support category.';
  }
}

function ticketOverwrites(guild, member) {
  const me = guild.members.me;
  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: member.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
      ],
    },
  ];
  if (me) {
    overwrites.push({
      id: me.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
      ],
    });
  }
  return overwrites;
}

/**
 * Creates (or finds) the member's ticket channel.
 * Never deletes an existing ticket: that is only done by the Close button.
 */
async function createTicket(guild, member) {
  const key = `${guild.id}:${member.id}`;

  const recent = state.recent.get(key);
  if (recent && Date.now() - recent.at < CREATE_TTL_MS) {
    const cached = guild.channels.cache.get(recent.channelId);
    if (cached) return cached;
    state.recent.delete(key);
  }

  const category = await resolveCategory(guild);
  if (!category) throw new Error('No support category is available and it could not be created.');

  const alreadyOpen = findOpenTicket(guild, category.id, member.id);
  if (alreadyOpen) return alreadyOpen;

  let channel;
  try {
    channel = await guild.channels.create({
      name: ticketChannelName(member.user),
      type: ChannelType.GuildText,
      parent: category.id,
      topic: ticketTopic(member.id),
      permissionOverwrites: ticketOverwrites(guild, member),
      reason: `Support ticket opened by ${member.user.tag} (${member.id})`,
    });
  } catch (error) {
    logError('ticket:create', error);
    throw new Error(explainChannelCreateError(error));
  }

  state.recent.set(key, { channelId: channel.id, at: Date.now() });

  // Move the ticket to the top of the category.
  try {
    await channel.setPosition(0);
  } catch {
    // Non-fatal: position is cosmetic.
  }

  try {
    await channel.send({ content: ticketWelcomeContent(member.user), components: [buildTicketWelcomeRow()] });
  } catch (error) {
    logError('ticket:welcome', error);
  }

  return channel;
}

async function handleButton(interaction) {
  if (interaction.customId === CREATE_TICKET_BUTTON) {
    if (!interaction.inGuild() || !interaction.guild) {
      await interaction.reply({ content: 'Tickets can only be opened inside a server.', flags: EPHEMERAL });
      return;
    }

    await interaction.deferReply({ flags: EPHEMERAL });
    try {
      const channel = await createTicket(interaction.guild, interaction.member);
      await interaction.editReply({ content: `Your ticket is ready: <#${channel.id}>` });
    } catch (error) {
      logError('ticket:create', error);
      await interaction.editReply({ content: error.message });
    }
    return;
  }

  if (interaction.customId === CLOSE_TICKET_BUTTON) {
    const channel = interaction.channel;
    if (!channel) return;

    const perms = interaction.memberPermissions ?? new PermissionsBitField();
    if (!canCloseTicket(perms, channel.topic, interaction.user.id)) {
      await interaction.reply({
        content: 'Only the person who opened this ticket or staff can close it.',
        flags: EPHEMERAL,
      });
      return;
    }
    await interaction.reply({ content: 'Closing this ticket…', flags: EPHEMERAL });
    try {
      await channel.delete(`Ticket closed by ${interaction.user.tag} (${interaction.user.id})`);
    } catch (error) {
      logError('ticket:close', error);
      await interaction.editReply({ content: 'I could not delete this ticket channel. Check my Manage Channels permission.' });
    }
  }
}

// ---------------------------------------------------------------------------
// Health endpoint (Railway) + gateway login
// ---------------------------------------------------------------------------

const startedAt = Date.now();

const healthServer = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/' || req.url === '/api/health') {
    const body = JSON.stringify({
      ok: true,
      status: client.isReady() ? 'online' : 'connecting',
      user: client.user?.tag ?? null,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    });
    res.writeHead(client.isReady() ? 200 : 503, { 'content-type': 'application/json' });
    res.end(body);
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: false }));
});

healthServer.listen(Number(PORT), '0.0.0.0', () => {
  log(`[health] listening on 0.0.0.0:${PORT}`);
});

const shutdown = async (signal) => {
  log(`[shutdown] ${signal}`);
  healthServer.close();
  try {
    await client.destroy();
  } catch (error) {
    logError('shutdown', error);
  }
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

client.on(Events.Error, (error) => logError('client', error));
process.on('unhandledRejection', (error) => logError('unhandledRejection', error));

client.login(BOT_TOKEN).catch((error) => {
  logError('login', error);
  process.exit(1);
});
