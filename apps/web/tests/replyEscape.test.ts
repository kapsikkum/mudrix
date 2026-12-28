import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  nextReplyCancelled,
  replyEscapeAction,
  showReplyCancelledNotice,
  type ReplyEscapeInput,
} from '../src/app/features/timeline/composer/replyEscape.ts';
import { addEscapeLayer, hasEscapeLayer, newLayerOrder } from '../src/app/hooks/escapeLayers.ts';

const base: ReplyEscapeInput = {
  key: 'Escape',
  hasReply: true,
  hasEscapeLayer: false,
};

const decide = (patch: Partial<ReplyEscapeInput>) => replyEscapeAction({ ...base, ...patch });

test('Escape with a reply and nothing above the composer cancels the reply', () => {
  assert.equal(decide({}), 'cancel-reply');
});

test('Escape with a menu, picker or dialog open closes that first and keeps the reply', () => {
  assert.equal(decide({ hasEscapeLayer: true }), 'close-layer-first');
});

test('Escape without a reply, or another key, does nothing', () => {
  assert.equal(decide({ hasReply: false }), 'none');
  assert.equal(decide({ key: 'Enter' }), 'none');
  assert.equal(decide({ key: 'e' }), 'none');
});

test('a press a field used, or one ending an input method composition, does nothing', () => {
  assert.equal(decide({ defaultPrevented: true }), 'none');
  assert.equal(decide({ isComposing: true }), 'none');
});

test('the reply-cancelled notice shows until the draft is sent or a reply attaches', () => {
  const notice = (patch: Partial<Parameters<typeof showReplyCancelledNotice>[0]>) =>
    showReplyCancelledNotice({ cancelled: true, hasReply: false, hasDraft: true, ...patch });
  assert.equal(notice({}), true);
  // Draft sent or emptied: nothing left to warn about.
  assert.equal(notice({ hasDraft: false }), false);
  // A new reply attached: the draft is a reply again.
  assert.equal(notice({ hasReply: true }), false);
  // Never cancelled: no notice.
  assert.equal(notice({ cancelled: false }), false);
});

test('emptying or sending the draft clears the flag so the next draft shows no notice', () => {
  let cancelled = true;
  // Draft still present: the flag carries over and the notice shows.
  cancelled = nextReplyCancelled({ cancelled, hasReply: false, hasDraft: true });
  assert.equal(cancelled, true);
  // Draft sent/emptied: the flag itself clears.
  cancelled = nextReplyCancelled({ cancelled, hasReply: false, hasDraft: false });
  assert.equal(cancelled, false);
  // Typing the next, unrelated draft: no notice leaks into it.
  cancelled = nextReplyCancelled({ cancelled, hasReply: false, hasDraft: true });
  assert.equal(cancelled, false);
  assert.equal(showReplyCancelledNotice({ cancelled, hasReply: false, hasDraft: true }), false);
  // Attaching a new reply also clears it.
  assert.equal(nextReplyCancelled({ cancelled: true, hasReply: true, hasDraft: true }), false);
});

test('a registered layer above the composer takes the press before the reply is cancelled', () => {
  const win = new EventTarget() as unknown as Window;
  const decideWithLayers = () =>
    replyEscapeAction({ ...base, hasEscapeLayer: hasEscapeLayer(win) });
  assert.equal(decideWithLayers(), 'cancel-reply');
  const remove = addEscapeLayer({ order: newLayerOrder(), win, close: () => {} });
  assert.equal(decideWithLayers(), 'close-layer-first');
  remove();
  assert.equal(decideWithLayers(), 'cancel-reply');
});
