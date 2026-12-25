const { initializeApp, getApps, cert } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { getMessaging } = require('firebase-admin/messaging');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();
  try {
    if (!getApps().length) initializeApp({
      credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)),
      databaseURL: 'https://belajarlinearlayout-515c7-default-rtdb.firebaseio.com'
    });
    const idToken = (req.headers.authorization || '').replace('Bearer ', '');
    const { uid } = await getAuth().verifyIdToken(idToken);
    const cid = String(req.body?.cid || '');
    if (!/^[\w-]{3,200}$/.test(cid)) return res.status(400).end();

    const db = getDatabase();
    const val = async p => (await db.ref(p).get()).val();
    const members = (await val(`chats/${cid}/members`)) || {};
    if (members[uid] !== true) return res.status(403).end();

    if (req.body.call) {
      const to = String(req.body.to || '');
      if (to === uid || members[to] !== true) return res.status(403).end();
      if (await val(`users/${to}/noCall`)) return res.status(200).json({ sent: 0 });
      const ring = await val(`ring/${to}`);
      if (!ring || ring.from !== uid) return res.status(200).json({ sent: 0 });
      const first = await db.ref(`notified/ring/${ring.id}/${to}`).transaction(v => (v ? undefined : true));
      const tokens = Object.keys((await val(`fcmTokens/${to}`)) || {});
      if (!first.committed || !tokens.length) return res.status(200).json({ sent: 0 });
      const r = await getMessaging().sendEachForMulticast({
        tokens,
        data: { type: 'call', peer: uid, title: (await val(`users/${uid}/name`)) || 'Pengguna',
          body: ring.video ? 'FaceTime Video masuk' : 'FaceTime Audio masuk' },
        android: { priority: 'high', ttl: 45000 }
      });
      return res.status(200).json({ sent: r.successCount });
    }

    // pesan terbaru milik pengirim (maks. 2 menit), diberitahukan sekali saja
    const last = (await db.ref(`chats/${cid}/msgs`).orderByChild('t').limitToLast(10).get()).val() || {};
    const found = Object.entries(last).filter(([, m]) => m.from === uid && !m.del && Date.now() - m.t < 120000).pop();
    if (!found) return res.status(200).json({ sent: 0 });
    const [id, msg] = found;
    const once = await db.ref(`notified/${cid}/${id}`).transaction(v => (v ? undefined : true));
    if (!once.committed) return res.status(200).json({ sent: 0 });

    const isGroup = cid.startsWith('g_');
    const name = (await val(`users/${uid}/name`)) || 'Pesan baru';
    const title = isGroup ? `${name} · ${(await val(`chats/${cid}/group/name`)) || 'Grup'}` : name;
    const labels = { image: 'Foto', video: 'Video', audio: 'Pesan suara', file: 'Berkas', loc: 'Lokasi' };
    const body = String(msg.text || labels[msg.kind] || 'Pesan baru').slice(0, 120);

    let sent = 0;
    for (const to of Object.keys(members)) {
      if (to === uid || (await val(`blocked/${to}/${uid}`))) continue;
      const tokens = Object.keys((await val(`fcmTokens/${to}`)) || {});
      if (!tokens.length) continue;
      const result = await getMessaging().sendEachForMulticast({
        tokens,
        data: { title, body, peer: isGroup ? cid : uid },
        android: { priority: 'high' }
      });
      sent += result.successCount;
      await Promise.all(result.responses.map((r, i) =>
        r.error?.code === 'messaging/registration-token-not-registered'
          ? db.ref(`fcmTokens/${to}/${tokens[i]}`).remove() : null));
    }
    res.status(200).json({ sent });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'gagal' });
  }
};
