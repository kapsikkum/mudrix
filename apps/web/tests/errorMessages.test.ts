import assert from 'node:assert/strict';
import { test } from 'node:test';
import { friendlyError, getErrorMessage, getRawErrorMessage } from '../src/util/error.ts';

function matrixErr(errcode: string, message: string) {
  return Object.assign(new Error(message), { code: 'matrix', errcode });
}

function coreErr(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

test('translates raw invite permission error into plain English and marks fatal', () => {
  const err = matrixErr(
    'M_FORBIDDEN',
    'Auth check failed: sender does not have enough power to invite'
  );
  const result = friendlyError(err, 'invite');
  assert.equal(result.message, "You don't have permission to invite people to this room.");
  assert.equal(result.isPermissionOrFatal, true);
  assert.equal(result.raw, 'Auth check failed: sender does not have enough power to invite');
  assert.equal(getErrorMessage(err, 'invite'), result.message);
});

test('handles raw power-level text even without errcode', () => {
  const err = new Error('Auth check failed: sender does not have enough power to invite');
  const result = friendlyError(err, 'invite');
  assert.equal(result.message, "You don't have permission to invite people to this room.");
  assert.equal(result.isPermissionOrFatal, true);
});

test('keeps fixable invite errors non-fatal so modal input is preserved', () => {
  const invalid = coreErr('invalidId', 'invalid identifier: missing leading sigil');
  assert.equal(friendlyError(invalid, 'invite').isPermissionOrFatal, false);
  assert.match(friendlyError(invalid, 'invite').message, /valid Matrix ID/);

  const notFound = matrixErr('M_NOT_FOUND', 'User @ghost:example.org not found');
  const nf = friendlyError(notFound, 'invite');
  assert.equal(nf.isPermissionOrFatal, false);
  assert.equal(nf.message, "We couldn't find that user. Check the user ID and try again.");

  const already = matrixErr('M_FORBIDDEN', '@alice:example.org is already in the room');
  const al = friendlyError(already, 'invite');
  assert.equal(al.isPermissionOrFatal, false);
  assert.equal(al.message, 'That person is already in this room.');

  const blocked = matrixErr('ORG.MATRIX.MSC4155.INVITE_BLOCKED', 'User blocks invites');
  const bl = friendlyError(blocked, 'invite');
  assert.equal(bl.isPermissionOrFatal, false);
  assert.equal(bl.message, "This person isn't accepting invites right now.");
});

test('maps context-specific M_FORBIDDEN errors cleanly', () => {
  const err = matrixErr('M_FORBIDDEN', 'You cannot kick users');
  assert.equal(
    friendlyError(err, 'kick').message,
    "You don't have permission to kick members from this room."
  );
  assert.equal(
    friendlyError(err, 'ban').message,
    "You don't have permission to ban members from this room."
  );
  assert.equal(
    friendlyError(err, 'post').message,
    "You don't have permission to send messages in this room."
  );
  assert.equal(
    friendlyError(err, 'settings').message,
    "You don't have permission to change settings for this room."
  );
  assert.equal(
    friendlyError(err, 'redact').message,
    "You don't have permission to delete this message."
  );
});

test('maps network, rate limit, too large, and server errors', () => {
  const net = coreErr('network', 'error sending request for url (https://matrix.example.org)');
  assert.equal(
    friendlyError(net).message,
    "Couldn't reach the server. Check your internet connection and try again."
  );
  assert.equal(friendlyError(net).isPermissionOrFatal, false);

  const rl = matrixErr('M_LIMIT_EXCEEDED', 'Too Many Requests');
  assert.equal(
    friendlyError(rl).message,
    "You're doing that too fast. Wait a moment and try again."
  );

  const big = matrixErr('M_TOO_LARGE', 'Request body too large');
  assert.equal(friendlyError(big).message, 'That file or request is too large for this server.');

  const gw = new Error('HTTP error: 502 Bad Gateway');
  assert.equal(
    friendlyError(gw).message,
    "The server isn't responding right now. Please try again in a moment."
  );
});

test('getRawErrorMessage preserves verbatim text and falls back cleanly', () => {
  assert.equal(getRawErrorMessage(new Error('raw detail')), 'raw detail');
  assert.equal(getRawErrorMessage('plain string'), 'plain string');
  assert.equal(getRawErrorMessage({ errcode: 'M_UNKNOWN' }), 'M_UNKNOWN');
  assert.equal(getRawErrorMessage(null), '');
});
