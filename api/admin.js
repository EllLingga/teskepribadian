const { initializeApp, getApps, cert } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');

const URL_DB = 'https://belajarlinearlayout-515c7-default-rtdb.firebaseio.com';
const ADMIN = 'admin@messages.example.com';
const LIMIT = 1024 * 1024 * 1024; // 1 GB (paket gratis Spark)

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();
  try {
    const credential = cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
    if (!getApps().length) initializeApp({ credential, databaseURL: URL_DB });
    const user = await getAuth().verifyIdToken((req.headers.authorization || '').replace('Bearer ', ''), true);
    if (user.email !== ADMIN) return res.status(403).json({ error: 'Khusus admin' });

    const db = getDatabase();
    const val = async p => (await db.ref(p).get()).val();
    const size = v => (v ? Buffer.byteLength(JSON.stringify(v)) : 0);
    const { access_token } = await credential.getAccessToken();
    const keys = async p => Object.keys((await (await fetch(`${URL_DB}/${p}.json?shallow=true&access_token=${access_token}`)).json()) || {});
    const ids = await keys('chats');

    const { action, cid } = req.body || {};
    if (action === 'delete') {
      const targets = cid === '*' ? ids : ids.filter(i => i === cid);
      for (const id of targets) {
        const members = Object.keys((await val(`chats/${id}/members`)) || {});
        const update = { [`chats/${id}/msgs`]: null, [`chats/${id}/react`]: null, [`chats/${id}/pin`]: null, [`notified/${id}`]: null };
        for (const m of members)
          if (await val(`userChats/${m}/${id}/t`)) update[`userChats/${m}/${id}/text`] = 'Chat dibersihkan admin';
        await db.ref().update(update);
      }
      return res.status(200).json({ deleted: targets.length });
    }

    const names = {};
    const name = async u => (names[u] ??= (await val(`users/${u}/name`)) || 'Akun terhapus');
    const chats = [];
    for (const id of ids) {
      const bytes = size(await val(`chats/${id}/msgs`));
      if (!bytes) continue;
      const title = id.startsWith('g_')
        ? 'Grup ' + ((await val(`chats/${id}/group/name`)) || '')
        : (await Promise.all(Object.keys((await val(`chats/${id}/members`)) || {}).map(name))).join(' & ');
      chats.push({ cid: id, title, bytes });
    }
    let other = 0;
    for (const node of await keys('')) if (node !== 'chats') other += size(await val(node));
    chats.sort((a, b) => b.bytes - a.bytes);
    res.status(200).json({ limit: LIMIT, other, total: other + chats.reduce((n, c) => n + c.bytes, 0), chats });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Gagal memproses' });
  }
};
