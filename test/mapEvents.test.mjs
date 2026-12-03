import test from 'node:test';
import assert from 'node:assert/strict';
import { mapEvent } from '../container/mapEvents.mjs';

const user = {
  id: '6912345678901234567', displayId: 'sim_viewer', nickname: 'Sim Viewer',
  avatarThumb: { urlList: ['http://insecure.example/a.jpg', 'https://p16.example/a.jpg'] },
  followInfo: { followStatus: 1 },
};
const common = { msgId: '7714905592494017293', createTime: '1796266805' };

test('chat maps to the TikFinity shape the extension forwards', () => {
  const m = mapEvent('chat', { common, user, content: 'hello' }, { host: 'sim_host' });
  assert.equal(m.event, 'chat');
  assert.deepEqual(m.data, {
    msgId: '7714905592494017293', createTime: '1796266805000', userId: '6912345678901234567',
    uniqueId: 'sim_viewer', nickname: 'Sim Viewer', profilePictureUrl: 'https://p16.example/a.jpg',
    followInfo: { followStatus: 1 }, tikfinityUsername: 'sim_host', comment: 'hello',
  });
});

test('empty chat is dropped', () => assert.equal(mapEvent('chat', { common, user, content: '' }, { host: 'h' }), null));

test('gift carries streak fields', () => {
  const m = mapEvent('gift', { common, user, giftId: 5655, repeatCount: 3, repeatEnd: 1, groupId: '99',
    gift: { name: 'Rose', diamondCount: 1, type: 1 } }, { host: 'h' });
  assert.equal(m.event, 'gift');
  assert.equal(m.data.giftId, 5655);
  assert.equal(m.data.giftName, 'Rose');
  assert.equal(m.data.diamondCount, 1);
  assert.equal(m.data.giftType, 1);
  assert.equal(m.data.repeatCount, 3);
  assert.equal(m.data.repeatEnd, true);
  assert.equal(m.data.groupId, '99');
});

test('in-progress streak packet has repeatEnd false', () => {
  const m = mapEvent('gift', { common, user, giftId: 5655, repeatCount: 1, repeatEnd: 0, gift: { type: 1 } }, { host: 'h' });
  assert.equal(m.data.repeatEnd, false);
});

test('like uses incremental count and running total', () => {
  const m = mapEvent('like', { common, user, count: 15, total: 1200 }, { host: 'h' });
  assert.equal(m.event, 'like');
  assert.equal(m.data.likeCount, 15);
  assert.equal(m.data.totalLikeCount, 1200);
});

test('follow and share carry identity', () => {
  assert.equal(mapEvent('follow', { common, user }, { host: 'h' }).data.uniqueId, 'sim_viewer');
  assert.equal(mapEvent('share', { common, user }, { host: 'h' }).event, 'share');
});

test('missing user fields fall back safely', () => {
  const m = mapEvent('chat', { common: {}, content: 'x' }, { host: 'h' });
  assert.equal(m.data.uniqueId, '');
  assert.equal(m.data.profilePictureUrl, '');
  assert.equal(m.data.followInfo.followStatus, 0);
  assert.equal(m.data.msgId, '');
});

test('millisecond createTime is kept', () => {
  assert.equal(mapEvent('chat', { common: { createTime: '1796266805123' }, user, content: 'x' }, { host: 'h' }).data.createTime, '1796266805123');
});

test('unknown kinds and bad payloads are ignored', () => {
  assert.equal(mapEvent('roomUser', { common, user }, { host: 'h' }), null);
  assert.equal(mapEvent('chat', null, { host: 'h' }), null);
});
