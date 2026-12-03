// Turns tiktok-live-connector 2.5.0 events (v3 protobuf field names) into the TikFinity
// `{ event, data }` shape the game pages already understand. Pure; no I/O.

export const RELAY_EVENTS = ['chat', 'gift', 'like', 'follow', 'share'];

const toMsString = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return String(Date.now());
  return String(n < 1e12 ? Math.round(n * 1000) : Math.round(n));
};

function firstHttpsUrl(user) {
  for (const img of [user?.avatarThumb, user?.avatarMedium, user?.avatarLarge]) {
    const url = (img?.urlList ?? []).find((u) => typeof u === 'string' && /^https:\/\//.test(u));
    if (url) return url;
  }
  return '';
}

function identity(d, host) {
  const u = d?.user ?? {};
  const uniqueId = typeof u.displayId === 'string' ? u.displayId : '';
  return {
    msgId: d?.common?.msgId ? String(d.common.msgId) : '',
    createTime: toMsString(d?.common?.createTime),
    userId: u.id != null ? String(u.id) : '',
    uniqueId,
    nickname: typeof u.nickname === 'string' && u.nickname ? u.nickname : uniqueId,
    profilePictureUrl: firstHttpsUrl(u),
    followInfo: { followStatus: Number(u.followInfo?.followStatus ?? 0) || 0 },
    // Games credit wins to the host through this field (TikFinity sets it for its account).
    tikfinityUsername: host,
  };
}

/**
 * @param {string} kind one of RELAY_EVENTS
 * @param {object} d    the library's event payload
 * @param {{host: string}} ctx host = the streamer's TikTok handle, without "@"
 * @returns {{event: string, data: object} | null}
 */
export function mapEvent(kind, d, { host }) {
  if (!d || typeof d !== 'object') return null;
  const base = identity(d, host);
  switch (kind) {
    case 'chat':
      if (typeof d.content !== 'string' || !d.content) return null;
      return { event: 'chat', data: { ...base, comment: d.content } };
    case 'gift': {
      const g = d.gift ?? {};
      return {
        event: 'gift',
        data: {
          ...base,
          giftId: d.giftId != null ? Number(d.giftId) : null,
          giftName: typeof g.name === 'string' ? g.name : '',
          diamondCount: Number(g.diamondCount ?? 0) || 0,
          giftType: Number(g.type ?? 0) || 0,
          repeatCount: Number(d.repeatCount ?? 1) || 1,
          repeatEnd: Boolean(Number(d.repeatEnd ?? 0)),
          groupId: d.groupId != null ? String(d.groupId) : '',
        },
      };
    }
    case 'like':
      return {
        event: 'like',
        data: { ...base, likeCount: Number(d.count ?? 0) || 0, totalLikeCount: Number(d.total ?? 0) || 0 },
      };
    case 'follow':
      return { event: 'follow', data: base };
    case 'share':
      return { event: 'share', data: base };
    default:
      return null;
  }
}
