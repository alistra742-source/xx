import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CREATE_TICKET_BUTTON,
  canCloseTicket,
  commandData,
  buildPanelPayload,
  findOpenTicket,
  ticketChannelName,
  ticketTopic,
} from '../commands.js';

test('commands match the requested options', () => {
  const byName = Object.fromEntries(commandData.map((c) => [c.name, c]));

  const say = byName.say.options.map((o) => o.name);
  assert.deepEqual(say, ['message']);
  assert.equal(byName.say.options[0].required, true);

  for (const name of ['supportpanel', 'ticketpanel']) {
    assert.deepEqual(
      byName[name].options.map((o) => o.name),
      ['message', 'highlighted_message'],
    );
  }

  assert.deepEqual(byName.supportcategory.options.map((o) => o.name), ['category']);
  assert.deepEqual(byName.supportcategory.options[0].channel_types, [4]); // GuildCategory
});

test('support panel has a create-support-ticket button and strips pings', () => {
  const payload = buildPanelPayload('supportpanel', '**Need help?**', 'Open a ticket @everyone');
  assert.equal(payload.components.length, 1);
  const button = payload.components[0].toJSON().components[0];
  assert.equal(button.custom_id, CREATE_TICKET_BUTTON);
  assert.equal(button.label, 'Create support ticket');
  assert.equal(payload.content, '****Need help?****\nOpen a ticket');
  assert.deepEqual(payload.allowedMentions, { parse: [] });
});

test('panels fall back to defaults when options are empty', () => {
  const payload = buildPanelPayload('ticketpanel', null, '');
  assert.match(payload.content, /^\*\*Tickets\*\*\nClick the button below/);
});

test('ticket naming and topic helpers', () => {
  assert.equal(ticketChannelName({ username: 'John Doe', id: '123456789012345678' }), 'ticket-john-doe-5678');
  assert.equal(ticketChannelName({ globalName: 'J', username: 'x', id: '999' }), 'ticket-j-999');
  assert.equal(ticketTopic('42'), 'ticket-support 42');
});

test('findOpenTicket matches only text channels in the category with the member topic', () => {
  const guild = {
    channels: {
      cache: new Map([
        ['a', { type: 0, parentId: 'cat', topic: 'ticket-support 42', id: 'a' }],
        ['b', { type: 0, parentId: 'other', topic: 'ticket-support 42', id: 'b' }],
        ['c', { type: 4, parentId: 'cat', topic: 'ticket-support 42', id: 'c' }],
      ]),
    },
  };
  // Map-based cache.find works like discord.js Collection.find.
  guild.channels.cache.find = (fn) => [...guild.channels.cache.values()].find(fn);
  assert.equal(findOpenTicket(guild, 'cat', '42').id, 'a');
  assert.equal(findOpenTicket(guild, 'cat', '43'), null);
});

test('numeric-only names still produce a valid channel name', () => {
  assert.equal(ticketChannelName({ username: '1234', id: '123456789012345678' }), 'ticket-user-5678');
});

test('canCloseTicket allows the ticket owner and staff only', () => {
  const staff = { has: () => true };
  const member = { has: () => false };
  assert.equal(canCloseTicket(member, ticketTopic('42'), '42'), true);
  assert.equal(canCloseTicket(member, ticketTopic('42'), '7'), false);
  assert.equal(canCloseTicket(staff, ticketTopic('42'), '7'), true);
});
