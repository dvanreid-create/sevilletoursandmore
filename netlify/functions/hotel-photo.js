// hotel-photo.js — real property photo for a hotel via Google Places API (New).
// Request:  /.netlify/functions/hotel-photo?q=<hotel name, area, Spain>&city=<city, Spain>&w=<px>
// Uses the SAME server-side GOOGLE_PLACES_KEY as Malaga Dine (never exposed to the browser).
// Flow: Places Text Search resolves the property -> its first photo -> the photo bytes are proxied
// back and cached HARD at the Netlify CDN, so each hotel is fetched from Google at most ~once/month
// (keeps billing negligible). If the hotel/area has no photo, we RETRY with the city-level `city`
// query (e.g. "Córdoba, Spain") before giving up — so an area Booking/Places can't photo (e.g. El
// Brillante & La Arruzafa) still shows a real CITY photo instead of the branded tile. Only if even the
// city has no photo do we return the clean branded SVG tile, never broken. (DLR 2026-08-29; city fallback 2026-12-25)
const PLACES = "https://places.googleapis.com/v1";

function tileSVG() {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="520" viewBox="0 0 800 520">'
    + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
    + '<stop offset="0" stop-color="#0B5E8A"/><stop offset="1" stop-color="#0f2d3c"/></linearGradient></defs>'
    + '<rect width="800" height="520" fill="url(#g)"/>'
    + '<text x="400" y="272" text-anchor="middle" font-family="Anton,Arial,sans-serif" font-size="30" '
    + 'letter-spacing="1" fill="#ffffff" opacity="0.82">SEVILLE TOURS &amp; MORE</text></svg>';
}
function tile(status) {
  // Fallback tile must NOT stick in the CDN — otherwise a transient miss (or a bad key) caches a tile
  // for a long time and hides the real photo even after it's fixed. Keep it uncached. (DLR 2026-08-29)
  return { statusCode: status || 200,
    headers: { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store, max-age=0" },
    body: tileSVG() };
}

// Resolve ONE query to its first Google Places photo bytes, or null if nothing usable. (DLR 2026-12-25)
async function findPhoto(query, key, w, dbg) {
  const sr = await fetch(PLACES + "/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "places.id,places.displayName,places.photos"
    },
    body: JSON.stringify({ textQuery: query, maxResultCount: 1, regionCode: "ES", languageCode: "en" })
  });
  const sj = await sr.json().catch(() => ({}));
  if (dbg) { dbg.tries = dbg.tries || []; }
  if (!sr.ok) { if (dbg) dbg.tries.push({ q: query, searchStatus: sr.status, err: JSON.stringify(sj).slice(0, 200) }); return null; }
  const place = (sj.places || [])[0];
  const photoName = place && place.photos && place.photos[0] && place.photos[0].name;
  if (dbg) dbg.tries.push({ q: query, place: place && place.displayName && place.displayName.text, photo: !!photoName });
  if (!photoName) return null;
  const pr = await fetch(PLACES + "/" + photoName + "/media?maxWidthPx=" + w, { headers: { "X-Goog-Api-Key": key } });
  if (!pr.ok) { if (dbg) dbg.tries.push({ q: query, mediaStatus: pr.status }); return null; }
  const buf = Buffer.from(await pr.arrayBuffer());
  return { buf: buf, ct: pr.headers.get("content-type") || "image/jpeg" };
}

exports.handler = async (event) => {
  const key = process.env.GOOGLE_PLACES_KEY;
  const p = event.queryStringParameters || {};
  const q = (p.q || "").trim();
  const city = (p.city || "").trim();          // city-level fallback query (e.g. "Córdoba, Spain")
  const debug = !!p.debug;
  const dbg = { keyPresent: !!key, keyLen: key ? key.length : 0, q: q, city: city };
  let w = parseInt(p.w || "800", 10); if (!(w > 0)) w = 800; if (w > 1200) w = 1200;
  const jd = (o) => ({ statusCode: 200, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: JSON.stringify(o) });
  if (!key || !q) { if (debug) return jd({ ...dbg, stop: "no key or q" }); return tile(); }
  try {
    // 1) the specific hotel/area query; 2) fall back to the city so areas with no Places photo still show a real city photo.
    let photo = await findPhoto(q, key, w, debug ? dbg : null);
    if (!photo && city && city !== q) photo = await findPhoto(city, key, w, debug ? dbg : null);
    if (!photo) { if (debug) return jd({ ...dbg, ok: false }); return tile(); }
    if (debug) return jd({ ...dbg, ok: true, bytes: photo.buf.length });
    return {
      statusCode: 200,
      headers: {
        "content-type": photo.ct,
        "cache-control": "public, max-age=604800",
        "netlify-cdn-cache-control": "public, max-age=2592000, durable"
      },
      isBase64Encoded: true,
      body: photo.buf.toString("base64")
    };
  } catch (e) {
    if (debug) return jd({ ...dbg, exception: e && e.message ? e.message : String(e) });
    console.error("[hotel-photo] EXCEPTION", e && e.message ? e.message : String(e));
    return tile();
  }
};
