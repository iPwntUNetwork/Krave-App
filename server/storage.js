// Local file storage for development; Cloudflare R2 (S3-compatible) in production.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');

const IS_PROD = process.env.NODE_ENV === 'production';
const driver = process.env.STORAGE_DRIVER || (IS_PROD ? 'r2' : 'local');
const uploadsDir = process.env.UPLOADS_DIR || path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

let r2 = null;
let publicUrl = '';
let publicPathPrefix = '';
const privateBucket = driver === 'r2' ? String(process.env.R2_PRIVATE_BUCKET || '').trim() : '';
const privateDir = path.join(process.env.DATA_DIR || __dirname, 'private-media');
if (driver === 'local') fs.mkdirSync(privateDir, { recursive: true });
if (driver === 'r2') {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_URL } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET || !R2_PUBLIC_URL) {
    throw new Error('R2 storage requires R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, and R2_PUBLIC_URL');
  }
  let publicOrigin;
  try {
    const parsed = new URL(R2_PUBLIC_URL);
    if (parsed.protocol !== 'https:' || parsed.search || parsed.hash) throw new Error('invalid URL');
    publicOrigin = parsed.origin;
    publicPathPrefix = parsed.pathname.replace(/\/+$/, '');
  } catch {
    throw new Error('R2_PUBLIC_URL must be a valid HTTPS URL, such as https://images.kraveapp.date');
  }
  publicUrl = publicOrigin + publicPathPrefix;
  r2 = new S3Client({
    region: 'auto',
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
  });
} else if (driver !== 'local') {
  throw new Error(`Unsupported STORAGE_DRIVER: ${driver}`);
} else if (IS_PROD) {
  throw new Error('Production requires STORAGE_DRIVER=r2; local photo storage is not durable enough for launch');
}

function invalidImage(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function decodeImage(dataUrl) {
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) throw invalidImage('Send a JPEG, PNG or WebP image');
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > 6 * 1024 * 1024) throw invalidImage('Image must be under 6 MB');
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isWebp = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  if (!isJpeg && !isPng && !isWebp) throw invalidImage('File is not a valid JPEG, PNG or WebP image');
  if ((match[1] === 'jpeg' && !isJpeg) || (match[1] === 'png' && !isPng) || (match[1] === 'webp' && !isWebp)) {
    throw invalidImage('Image content does not match its declared format');
  }
  return {
    buffer,
    extension: isJpeg ? 'jpg' : isPng ? 'png' : 'webp',
    contentType: isJpeg ? 'image/jpeg' : isPng ? 'image/png' : 'image/webp',
  };
}

async function savePhoto(userId, dataUrl) {
  const { buffer, extension, contentType } = decodeImage(dataUrl);
  const key = `uploads/u${userId}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${extension}`;
  if (driver === 'r2') {
    await r2.send(new PutObjectCommand({
      Bucket: process.env.R2_BUCKET,
      Key: key,
      Body: buffer,
      ContentLength: buffer.length,
      ContentType: contentType,
      CacheControl: 'public, max-age=300, s-maxage=3600',
    }));
    return `${publicUrl}/${key}`;
  }
  const filename = path.basename(key);
  await fs.promises.writeFile(path.join(uploadsDir, filename), buffer, { flag: 'wx' });
  return `/uploads/${filename}`;
}

function privateMediaEnabled() {
  return driver === 'local' || Boolean(privateBucket && privateBucket !== process.env.R2_BUCKET);
}

function privateMediaError() {
  const error = new Error('Private image storage is not configured. Set R2_PRIVATE_BUCKET to a separate non-public R2 bucket, not R2_BUCKET.');
  error.statusCode = 503;
  return error;
}

function privateObjectKey(userId, dataUrl, category) {
  if (!['private', 'message-images'].includes(category)) throw invalidImage('Unsupported private image type');
  const { buffer, extension, contentType } = decodeImage(dataUrl);
  const key = `${category}/u${userId}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${extension}`;
  return { key, buffer, contentType };
}

function assertPrivateKey(key) {
  if (typeof key !== 'string' || !/^(?:private|message-images)\/u[0-9]+-[0-9]+-[a-f0-9]{16}\.(?:jpg|png|webp)$/.test(key)) {
    throw new Error('Invalid private media key');
  }
  return key;
}

async function savePrivateMedia(userId, dataUrl, category) {
  const { key, buffer, contentType } = privateObjectKey(userId, dataUrl, category);
  if (driver === 'r2') {
    if (!privateMediaEnabled()) throw privateMediaError();
    await r2.send(new PutObjectCommand({
      Bucket: privateBucket,
      Key: key,
      Body: buffer,
      ContentLength: buffer.length,
      ContentType: contentType,
      CacheControl: 'private, no-store',
    }));
  } else {
    const destination = path.resolve(privateDir, key);
    if (!destination.startsWith(`${path.resolve(privateDir)}${path.sep}`)) throw new Error('Invalid private media path');
    await fs.promises.mkdir(path.dirname(destination), { recursive: true });
    await fs.promises.writeFile(destination, buffer, { flag: 'wx' });
  }
  return key;
}

async function copyPrivateMedia(userId, sourceKey, category = 'message-images') {
  if (category !== 'message-images') throw invalidImage('Unsupported private image type');
  const source = assertPrivateKey(sourceKey);
  const media = await getPrivateMedia(source);
  const extension = media.contentType === 'image/jpeg' ? 'jpg' : media.contentType === 'image/png' ? 'png' : 'webp';
  const key = `message-images/u${Number(userId)}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${extension}`;
  if (driver === 'r2') {
    if (!privateMediaEnabled()) throw privateMediaError();
    await r2.send(new PutObjectCommand({
      Bucket: privateBucket,
      Key: key,
      Body: media.buffer,
      ContentLength: media.buffer.length,
      ContentType: media.contentType,
      CacheControl: 'private, no-store',
    }));
  } else {
    const destination = path.resolve(privateDir, key);
    if (!destination.startsWith(`${path.resolve(privateDir)}${path.sep}`)) throw new Error('Invalid private media path');
    await fs.promises.mkdir(path.dirname(destination), { recursive: true });
    await fs.promises.writeFile(destination, media.buffer, { flag: 'wx' });
  }
  return key;
}

async function getPrivateMedia(rawKey) {
  const key = assertPrivateKey(rawKey);
  if (driver === 'r2') {
    if (!privateMediaEnabled()) throw privateMediaError();
    const object = await r2.send(new GetObjectCommand({ Bucket: privateBucket, Key: key }));
    const contentType = ['image/jpeg', 'image/png', 'image/webp'].includes(object.ContentType) ? object.ContentType : '';
    if (!contentType || !object.Body?.transformToByteArray) throw new Error('Private image could not be read');
    return { buffer: Buffer.from(await object.Body.transformToByteArray()), contentType };
  }
  const destination = path.resolve(privateDir, key);
  if (!destination.startsWith(`${path.resolve(privateDir)}${path.sep}`)) throw new Error('Invalid private media path');
  const extension = path.extname(key).toLowerCase();
  const contentType = extension === '.jpg' ? 'image/jpeg' : extension === '.png' ? 'image/png' : 'image/webp';
  return { buffer: await fs.promises.readFile(destination), contentType };
}

async function deletePrivateMedia(rawKey) {
  const key = assertPrivateKey(rawKey);
  if (driver === 'r2') {
    if (!privateMediaEnabled()) throw privateMediaError();
    await r2.send(new DeleteObjectCommand({ Bucket: privateBucket, Key: key }));
    return;
  }
  const destination = path.resolve(privateDir, key);
  if (!destination.startsWith(`${path.resolve(privateDir)}${path.sep}`)) throw new Error('Invalid private media path');
  await fs.promises.unlink(destination).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

async function migrateLocalPhoto(url) {
  if (driver !== 'r2' || typeof url !== 'string' || !url.startsWith('/uploads/')) return null;
  const filename = path.basename(url.slice('/uploads/'.length));
  if (!filename || filename === '.' || filename === '..' || filename !== url.slice('/uploads/'.length)) return null;
  const buffer = await fs.promises.readFile(path.join(uploadsDir, filename));
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isWebp = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  if (!isJpeg && !isPng && !isWebp) throw new Error(`Legacy upload ${filename} is not a supported image`);
  const contentType = isJpeg ? 'image/jpeg' : isPng ? 'image/png' : 'image/webp';
  const key = `uploads/${filename}`;
  await r2.send(new PutObjectCommand({
    Bucket: process.env.R2_BUCKET,
    Key: key,
    Body: buffer,
    ContentLength: buffer.length,
    ContentType: contentType,
    CacheControl: 'public, max-age=300, s-maxage=3600',
  }));
  return `${publicUrl}/${key}`;
}

async function deletePhoto(url) {
  if (!url || typeof url !== 'string') return;
  if (url.startsWith('/uploads/')) {
    const filename = path.basename(url);
    if (!filename || filename === '.' || filename === '..') return;
    await fs.promises.unlink(path.join(uploadsDir, filename)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    return;
  }
  if (driver !== 'r2') return;
  let objectUrl;
  try { objectUrl = new URL(url); } catch { return; }
  const expectedPrefix = `${publicPathPrefix}/`;
  if (objectUrl.origin !== new URL(publicUrl).origin || !objectUrl.pathname.startsWith(expectedPrefix)) return;
  let key;
  try { key = decodeURIComponent(objectUrl.pathname.slice(expectedPrefix.length)); } catch { return; }
  if (!key.startsWith('uploads/') || key.split('/').some((part) => part === '.' || part === '..')) return;
  await r2.send(new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET, Key: key }));
}

module.exports = { driver, privateMediaEnabled, savePhoto, savePrivateMedia, copyPrivateMedia, getPrivateMedia, deletePrivateMedia, migrateLocalPhoto, deletePhoto };
