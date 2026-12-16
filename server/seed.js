const bcrypt = require('bcryptjs');
const db = require('./db');

// Engine-agnostic timestamp: SQLite wants 'YYYY-MM-DD HH:MM:SS',
// Postgres accepts an ISO string. Use DATE_TRUNC-friendly text both understand.
function hoursAgo(h) {
  return new Date(Date.now() - h * 3600 * 1000).toISOString();
}

const users = [
  // Demo account — email: demo@kraveapp.date / password: demo1234
  { email: 'demo@kraveapp.date', password: 'demo1234', name: 'Alex', age: 29, gender: 'Male',
    bio: 'Just moved to Melbourne and loving it so far. Always up for a coffee, a gallery wander, or a weekend hike.',
    interests: ['Coffee', 'Live music', 'Hiking', 'Photography'], lat: -37.8136, lng: 144.9631, city: 'Melbourne CBD', avatar_url: '' },
  { email: 'maya@example.com', password: 'password123', name: 'Maya', age: 27, gender: 'Female',
    bio: 'Illustrator and plant mum. I make zines, drink too much matcha, and I\'m always looking for new people to explore the city with.',
    interests: ['Art', 'Coffee', 'Markets', 'Books'], lat: -37.7982, lng: 144.9784, city: 'Fitzroy', avatar_url: '/avatars/avatar1.jpg' },
  { email: 'jack@example.com', password: 'password123', name: 'Jack', age: 31, gender: 'Male',
    bio: 'Software dev by day, amateur chef by night. Looking for someone to split dumplings and bad puns with.',
    interests: ['Food', 'Tech', 'Cycling', 'Comedy'], lat: -37.7651, lng: 144.9606, city: 'Brunswick', avatar_url: '/avatars/avatar2.jpg' },
  { email: 'zoe@example.com', password: 'password123', name: 'Zoe', age: 32, gender: 'Female',
    bio: 'Yoga teacher, dog person, and part-time trivia champion. Let\'s find the best brunch spot in Richmond.',
    interests: ['Yoga', 'Dogs', 'Trivia', 'Brunch'], lat: -37.8246, lng: 144.9937, city: 'Richmond', avatar_url: '/avatars/avatar3.jpg' },
  { email: 'liam@example.com', password: 'password123', name: 'Liam', age: 28, gender: 'Male',
    bio: 'Musician and surfer. I play in a band you\'ve probably never heard of. Keen to meet people who like live gigs.',
    interests: ['Music', 'Surfing', 'Gigs', 'Vinyl'], lat: -37.8386, lng: 144.9923, city: 'South Yarra', avatar_url: '/avatars/avatar4.jpg' },
  { email: 'emma@example.com', password: 'password123', name: 'Emma', age: 25, gender: 'Female',
    bio: 'Nurse, sunset chaser, and hopeless karaoke enthusiast. New to St Kilda and keen to make friends.',
    interests: ['Karaoke', 'Beaches', 'Sunsets', 'Dancing'], lat: -37.8678, lng: 144.9769, city: 'St Kilda', avatar_url: '/avatars/avatar5.jpg' },
  { email: 'noah@example.com', password: 'password123', name: 'Noah', age: 38, gender: 'Male',
    bio: 'Dad of two, craft beer enthusiast, and recovering footy tragic. Looking for good conversation and great coffee.',
    interests: ['Craft beer', 'Coffee', 'AFL', 'BBQ'], lat: -37.7667, lng: 144.9972, city: 'Northcote', avatar_url: '/avatars/avatar6.jpg' },
  { email: 'mia@example.com', password: 'password123', name: 'Mia', age: 29, gender: 'Female',
    bio: 'Marketing manager by day, salsa dancer by night. I\'ll teach you to dance if you teach me to cook.',
    interests: ['Dancing', 'Travel', 'Wine', 'Cooking'], lat: -37.85, lng: 144.99, city: 'Prahran', avatar_url: '/avatars/avatar7.jpg' },
  { email: 'ethan@example.com', password: 'password123', name: 'Ethan', age: 26, gender: 'Male',
    bio: 'Climber, gamer, and weekend road-tripper. Always down for a climbing session or a late-night ramen run.',
    interests: ['Climbing', 'Gaming', 'Road trips', 'Ramen'], lat: -37.8014, lng: 144.9014, city: 'Footscray', avatar_url: '/avatars/avatar8.jpg' },
  { email: 'olivia@example.com', password: 'password123', name: 'Olivia', age: 30, gender: 'Female',
    bio: 'Bookworm and film buff. I run a little book club and I\'m always up for a cinema night.',
    interests: ['Books', 'Film', 'Book club', 'Tea'], lat: -37.8067, lng: 144.968, city: 'Carlton', avatar_url: '/avatars/avatar9.jpg' },
  { email: 'lucas@example.com', password: 'password123', name: 'Lucas', age: 33, gender: 'Male',
    bio: 'Architect who loves architecture tours, espresso, and long bike rides along the Yarra.',
    interests: ['Cycling', 'Architecture', 'Espresso', 'Museums'], lat: -37.815, lng: 144.97, city: 'Melbourne CBD', avatar_url: '/avatars/avatar10.jpg' },
];

async function seed() {
  // wipe existing data (safe: seed is explicit)
  await db.exec('DELETE FROM messages');
  await db.exec('DELETE FROM likes');
  await db.exec('DELETE FROM photos');
  await db.exec('DELETE FROM blocks');
  await db.exec('DELETE FROM reports');
  await db.exec('DELETE FROM users');
  if (db.engine === 'sqlite') {
    try { await db.exec("DELETE FROM sqlite_sequence"); } catch { /* table may not exist */ }
  } else {
    // restart identity sequences so ids match the SQLite seed
    await db.exec('ALTER SEQUENCE users_id_seq RESTART WITH 1');
    await db.exec('ALTER SEQUENCE photos_id_seq RESTART WITH 1');
    await db.exec('ALTER SEQUENCE likes_id_seq RESTART WITH 1');
    await db.exec('ALTER SEQUENCE messages_id_seq RESTART WITH 1');
  }

  const ids = {};
  for (const u of users) {
    const info = await db.run(
      `INSERT INTO users (email, password_hash, name, age, gender, bio, interests, lat, lng, city, avatar_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [u.email, bcrypt.hashSync(u.password, 10), u.name, u.age, u.gender, u.bio,
       JSON.stringify(u.interests), u.lat, u.lng, u.city, u.avatar_url]
    );
    ids[u.name] = info.lastInsertRowid;
  }

  const like = (a, b, type) => db.run('INSERT INTO likes (from_user, to_user, type) VALUES (?, ?, ?)', [a, b, type]);
  await like(ids.Alex, ids.Maya, 'like');
  await like(ids.Maya, ids.Alex, 'like');   // match
  await like(ids.Alex, ids.Zoe, 'like');
  await like(ids.Zoe, ids.Alex, 'like');    // match
  await like(ids.Alex, ids.Jack, 'like');   // pending
  await like(ids.Liam, ids.Alex, 'like');   // incoming like
  await like(ids.Alex, ids.Emma, 'pass');
  await like(ids.Alex, ids.Noah, 'like');   // pending
  await like(ids.Mia, ids.Alex, 'like');    // incoming
  await like(ids.Olivia, ids.Alex, 'like'); // incoming

  // two-photo galleries for every seeded profile
  for (const u of users) {
    if (!u.avatar_url) continue;
    await db.run('INSERT INTO photos (user_id, url, position) VALUES (?, ?, ?)', [ids[u.name], u.avatar_url, 0]);
    const n = parseInt(u.avatar_url.replace(/\D+/g, ''), 10) || 1;
    await db.run('INSERT INTO photos (user_id, url, position) VALUES (?, ?, ?)', [ids[u.name], `/avatars/avatar${((n % 10) + 1)}.jpg`, 1]);
  }

  const msg = (a, b, text, when, read) =>
    db.run('INSERT INTO messages (sender_id, receiver_id, text, created_at, read) VALUES (?, ?, ?, ?, ?)', [a, b, text, when, read]);
  await msg(ids.Maya, ids.Alex, 'Hey! Saw you\'re nearby 😊', hoursAgo(26), 1);
  await msg(ids.Alex, ids.Maya, 'Hey Maya! Yes, just around the corner in the city', hoursAgo(25), 1);
  await msg(ids.Maya, ids.Alex, 'Nice! Fancy a coffee sometime this week?', hoursAgo(2), 0);
  await msg(ids.Zoe, ids.Alex, 'Hi Alex 👋', hoursAgo(50), 1);
  await msg(ids.Alex, ids.Zoe, 'Hi Zoe! How\'s your week going?', hoursAgo(49), 1);

  // a few people look recently active so "Active now" shows in the demo
  await db.run("UPDATE users SET last_active = datetime('now') WHERE id = ?", [ids.Maya]);
  await db.run("UPDATE users SET last_active = datetime('now') WHERE id = ?", [ids.Mia]);
  await db.run("UPDATE users SET last_active = datetime('now') WHERE id = ?", [ids.Liam]);
}

module.exports = { seed, users };

// run directly: node seed.js
if (require.main === module) {
  (async () => {
    if (db.engine === 'postgres') await db.migrate();
    await seed();
    console.log(`Seed complete (${db.engine}). Demo login: demo@kraveapp.date / demo1234`);
    await db.close();
  })().catch((e) => { console.error('Seed failed:', e); process.exit(1); });
}
