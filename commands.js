/**
 * Command definitions and the shared ticket-panel logic.
 *
 * Everything in here is pure (no discord.js runtime objects beyond the
 * builders) so it can be unit tested without a gateway connection.
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';

export const MAX_CONTENT = 2000;

/** Role that can post /say when BOT_OWNER_ROLE_ID is not set. */
export const DEFAULT_OWNER_ROLE_ID = '1549148675681558679';
export const OWNER_ROLE_ID = process.env.BOT_OWNER_ROLE_ID || DEFAULT_OWNER_ROLE_ID;

export const CREATE_TICKET_BUTTON = 'ticket:create';
export const CLOSE_TICKET_BUTTON = 'ticket:close';

/** Must match what /support on Discord produces (lowercase, spaces -> "-"). */
export const TICKET_TOPIC_PREFIX = 'ticket-support';

export const commands = [
  new SlashCommandBuilder()
    .setName('say')
    .setDescription('Send a message as the bot. Bot owner only.')
    .addStringOption((option) =>
      option.setName('message').setDescription('What the bot should say').setRequired(true).setMaxLength(MAX_CONTENT),
    )
    .setDMPermission(false),

  new SlashCommandBuilder()
    .setName('supportpanel')
    .setDescription('Post a support panel with a "Create support ticket" button.')
    .addStringOption((option) =>
      option
        .setName('message')
        .setDescription('Panel body text (leave empty for the default text)')
        .setMaxLength(MAX_CONTENT),
    )
    .addStringOption((option) =>
      option
        .setName('highlighted_message')
        .setDescription('Bold title shown above the message (leave empty for the default)')
        .setMaxLength(256),
    )
    .setDMPermission(false),

  new SlashCommandBuilder()
    .setName('ticketpanel')
    .setDescription('Post a ticket panel with a "Create ticket" button.')
    .addStringOption((option) =>
      option
        .setName('message')
        .setDescription('Panel body text (leave empty for the default text)')
        .setMaxLength(MAX_CONTENT),
    )
    .addStringOption((option) =>
      option
        .setName('highlighted_message')
        .setDescription('Bold title shown above the message (leave empty for the default)')
        .setMaxLength(256),
    )
    .setDMPermission(false),

  new SlashCommandBuilder()
    .setName('supportcategory')
    .setDescription('Choose the category new support tickets are created in.')
    .addChannelOption((option) =>
      option
        .setName('category')
        .setDescription('Category for tickets (leave empty to show the current one)')
        .addChannelTypes(ChannelType.GuildCategory),
    )
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
];

export const commandData = commands.map((command) => command.toJSON());

export const commandNames = commands.map((command) => command.name);

const PANEL_DEFAULTS = {
  supportpanel: {
    title: 'Support',
    body: 'Need a hand? Click the button below and a private ticket will be opened for you.',
    label: 'Create support ticket',
  },
  ticketpanel: {
    title: 'Tickets',
    body: 'Click the button below to open a ticket.',
    label: 'Create ticket',
  },
};

const stripMentions = (value) => value.replace(/@(everyone|here)/g, '').trim();

/**
 * Builds the panel message payload (content + one button row).
 * Panels never ping @everyone/@here even if those are typed in the options.
 */
export function buildPanelPayload(kind, highlightedMessage, message) {
  const defaults = PANEL_DEFAULTS[kind];
  if (!defaults) throw new Error(`Unknown panel kind: ${kind}`);

  const title = stripMentions(highlightedMessage ?? '') || defaults.title;
  const body = stripMentions(message ?? '') || defaults.body;
  const content = `**${title}**\n${body}`.slice(0, MAX_CONTENT);

  const button = new ButtonBuilder()
    .setCustomId(CREATE_TICKET_BUTTON)
    .setLabel(defaults.label)
    .setStyle(ButtonStyle.Primary);

  return {
    content,
    components: [new ActionRowBuilder().addComponents(button)],
    allowedMentions: { parse: [] },
  };
}

export function isPanelKind(kind) {
  return Object.hasOwn(PANEL_DEFAULTS, kind);
}

/**
 * Ergonomic ticket channel name for a member, e.g. `ticket-john-doe-1234`.
 * Discord rejects channel names that are just a number, so a fallback name
 * always keeps some letters in it.
 */
export function ticketChannelName(user) {
  const slug = (user?.globalName || user?.username || 'user')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  const base = /[a-z]/.test(slug) ? slug : 'user';
  const suffix = user?.id ? user.id.slice(-4) : '';
  const raw = suffix ? `ticket-${base || 'user'}-${suffix}` : `ticket-${base || 'user'}`;
  return raw.slice(0, 100);
}

/** Channel topic used to find a member's existing open ticket. */
export function ticketTopic(userId) {
  return `${TICKET_TOPIC_PREFIX} ${userId}`;
}

/** Returns the member's open ticket channel in the guild, if there is one. */
export function findOpenTicket(guild, categoryId, userId) {
  const isTicket = (channel) =>
    channel.type === ChannelType.GuildText &&
    (categoryId ? channel.parentId === categoryId : true) &&
    channel.topic === ticketTopic(userId);

  return guild.channels.cache.find(isTicket) ?? null;
}

/** Welcome message for a freshly created ticket channel. */
export function ticketWelcomeContent(user) {
  return [
    `<@${user.id}> welcome to your ticket!`,
    '',
    'Describe your issue below and a staff member will help you as soon as possible.',
    'Staff can close this ticket with the button below.',
  ].join('\n');
}

export function buildTicketWelcomeRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(CLOSE_TICKET_BUTTON).setLabel('Close ticket').setStyle(ButtonStyle.Danger),
  );
}

/**
 * Whether a member may delete a ticket channel. The ticket owner may always
 * close their own ticket; staff need Manage Channels.
 */
export function canCloseTicket(memberPermissions, channelTopic, userId) {
  if (channelTopic && channelTopic === ticketTopic(userId)) return true;
  return Boolean(memberPermissions?.has?.(PermissionFlagsBits.ManageChannels));
}

export const EPHEMERAL = MessageFlags.Ephemeral;
