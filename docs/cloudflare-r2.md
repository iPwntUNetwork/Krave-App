# Cloudflare R2 image storage

KRAVE uploads profile images through its authenticated Node API to an R2 bucket. The API stores only the object URL in PostgreSQL; the browser loads that public URL from Cloudflare's CDN custom domain. R2 credentials are server-only and must never be placed in Vite/client variables.

## Create the bucket and custom domain

1. In Cloudflare, create an R2 bucket such as `krave-profile-images`.
2. Create an R2 API token restricted to that bucket with object read/write access. Copy its Access Key ID and Secret Access Key directly to the VPS `.env`; do not send them in chat or commit them.
3. In the bucket's **Settings → Custom Domains**, attach `images.kraveapp.date`. Cloudflare configures the custom domain/DNS integration; do not point this hostname directly at the R2 S3 API endpoint.
4. Set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET=krave-profile-images`, and `R2_PUBLIC_URL=https://images.kraveapp.date` in `.env`.
5. Set `STORAGE_DRIVER=r2`. Production defaults to R2 and intentionally fails startup if R2 configuration is missing. Local development defaults to filesystem storage.

The app sends JPEG/PNG/WebP bytes to the bucket using the S3-compatible R2 API and returns a URL under `R2_PUBLIC_URL`. Objects are written under `uploads/` with unique names, and carry `Cache-Control: public, max-age=300, s-maxage=3600`. The browser cache is five minutes and shared/CDN caches may retain an object for up to one hour; allow for that TTL after deletion unless you configure and use Cloudflare cache purging.

## Verify before launch

- Upload a profile image and check that its URL uses `https://images.kraveapp.date/`.
- Open the image URL in a browser and confirm the response is an image with the expected cache headers.
- Delete the image in KRAVE and confirm it is removed from the bucket; remember cached copies may remain until their TTL expires.
- Check `/api/health` reports `storage: "r2"`.
- Confirm the bucket custom domain is public by design. Do not store private documents, identity files, or images that should not be fetchable by anyone with the URL.

On production startup, the app migrates referenced legacy `/uploads/...` files from `/data/uploads` to R2, updates their PostgreSQL URLs, then removes the local copies. Take a backup of `/data` and PostgreSQL before the first R2-enabled deployment. Missing legacy files are logged and left unchanged; check the startup logs and fix any broken profile images.
