/**
 * Netlify Serverless Function
 * Path:    netlify/functions/create-calendar-event.js
 * Route:   /.netlify/functions/create-calendar-event
 *          (also mapped to /api/create-calendar-event via netlify.toml)
 *
 * Flow:
 *   1. Frontend sends booking JSON (POST)
 *   2. This function gets a fresh OAuth2 access token using the refresh token
 *   3. Creates a Google Calendar event on roeifaragi6@gmail.com
 *   4. Returns { success: true } — user sees "תור נקבע" and nothing else
 *
 * ─── ENV Variables (Netlify → Site Settings → Environment Variables) ───
 *
 *   GOOGLE_CLIENT_ID      → Google Cloud Console → OAuth 2.0 Client ID
 *   GOOGLE_CLIENT_SECRET  → Google Cloud Console → OAuth 2.0 Client Secret
 *   GOOGLE_REFRESH_TOKEN  → from OAuth Playground (one-time setup below)
 *   GOOGLE_CALENDAR_ID    → roeifaragi6@gmail.com
 *
 * ─── One-time setup to get GOOGLE_REFRESH_TOKEN ────────────────────────
 *
 *   1. Go to: https://console.cloud.google.com
 *      - Create a project (or use existing)
 *      - Enable "Google Calendar API"
 *      - Go to: APIs & Services → Credentials → Create Credentials → OAuth client ID
 *      - Application type: Web application
 *      - Authorized redirect URIs: https://developers.google.com/oauthplayground
 *      - Save CLIENT_ID and CLIENT_SECRET
 *
 *   2. Go to: https://developers.google.com/oauthplayground
 *      - Click ⚙ (top right) → check "Use your own OAuth credentials"
 *      - Enter CLIENT_ID and CLIENT_SECRET
 *      - In Step 1, find "Google Calendar API v3" → select:
 *          https://www.googleapis.com/auth/calendar
 *      - Click "Authorize APIs" → sign in with roeifaragi6@gmail.com
 *      - In Step 2, click "Exchange authorization code for tokens"
 *      - Copy the "Refresh token" value → paste as GOOGLE_REFRESH_TOKEN
 *
 *   3. Set all 4 ENV vars in Netlify, redeploy → done.
 * ───────────────────────────────────────────────────────────────────────
 */

'use strict';

const https = require('https');

/* ── Helper: HTTPS POST ─────────────────────────────────────────────── */
function post(hostname, path, headers, body) {
  return new Promise((resolve, reject) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const req = https.request(
      {
        hostname,
        path,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, body: raw });
          }
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

/* ── Step 1: Exchange refresh token for a fresh access token ─────────── */
async function getAccessToken() {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = process.env;

  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) {
    throw new Error(
      'Missing ENV: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN'
    );
  }

  const body = new URLSearchParams({
    client_id:     GOOGLE_CLIENT_ID,
    client_secret: GOOGLE_CLIENT_SECRET,
    refresh_token: GOOGLE_REFRESH_TOKEN,
    grant_type:    'refresh_token',
  }).toString();

  const res = await post(
    'oauth2.googleapis.com',
    '/token',
    { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  );

  if (!res.body.access_token) {
    throw new Error('Failed to get access token: ' + JSON.stringify(res.body));
  }

  return res.body.access_token;
}

/* ── Step 2: Build the Google Calendar event object ──────────────────── */
function buildEvent(booking) {
  const { service, price, name, phone, email, date, time, notes } = booking;

  // Build start/end ISO strings (Asia/Jerusalem, no offset needed — timeZone handles it)
  const startDT = `${date}T${time}:00`;
  const endDate  = new Date(`${date}T${time}:00`);
  endDate.setMinutes(endDate.getMinutes() + 60);     // 1-hour slot
  const endDT = endDate.toISOString().slice(0, 19);  // "YYYY-MM-DDTHH:MM:SS"

  // Human-readable description for the calendar event
  const description = [
    `👤 לקוח:   ${name}`,
    `📞 טלפון:  ${phone}`,
    email ? `📧 אימייל: ${email}` : null,
    ``,
    `✂ שירות:  ${service}`,
    `💰 מחיר:  ₪${price}`,
    notes ? `📝 הערות: ${notes}` : null,
    ``,
    `— נקבע אונליין דרך מערכת קביעת תורים —`,
  ].filter(Boolean).join('\n');

  const calId = process.env.GOOGLE_CALENDAR_ID || 'roeifaragi6@gmail.com';

  return {
    summary:     `תור: ${service} — ${name}`,
    description,
    start: { dateTime: startDT, timeZone: 'Asia/Jerusalem' },
    end:   { dateTime: endDT,   timeZone: 'Asia/Jerusalem' },
    // Send invite to owner + customer (if email provided)
    attendees: [
      { email: calId, displayName: 'הספרה', responseStatus: 'accepted' },
      ...(email ? [{ email, displayName: name }] : []),
    ],
    reminders: {
      useDefault: false,
      overrides: [
        { method: 'email', minutes: 60 },
        { method: 'popup', minutes: 30 },
      ],
    },
    colorId: '5',   // banana — easy to spot in calendar
  };
}

/* ── Step 3: POST event to Google Calendar REST API ──────────────────── */
async function createEvent(accessToken, event) {
  const calId = encodeURIComponent(
    process.env.GOOGLE_CALENDAR_ID || 'roeifaragi6@gmail.com'
  );

  return new Promise((resolve, reject) => {
    const body = JSON.stringify(event);
    const req = https.request(
      {
        hostname: 'www.googleapis.com',
        path:     `/calendar/v3/calendars/${calId}/events?sendUpdates=all`,
        method:   'POST',
        headers: {
          Authorization:   `Bearer ${accessToken}`,
          'Content-Type':  'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

/* ── Netlify handler ──────────────────────────────────────────────────── */
exports.handler = async (event) => {
  const CORS = {
    'Access-Control-Allow-Origin':  '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
  };

  // Handle CORS preflight
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers: CORS,
      body: JSON.stringify({ success: false, error: 'Method not allowed' }),
    };
  }

  // Parse & validate body
  let booking;
  try {
    booking = JSON.parse(event.body);
  } catch {
    return {
      statusCode: 400,
      headers: CORS,
      body: JSON.stringify({ success: false, error: 'Invalid JSON body' }),
    };
  }

  const required = ['name', 'phone', 'service', 'price', 'date', 'time'];
  for (const field of required) {
    if (!booking[field] && booking[field] !== 0) {
      return {
        statusCode: 400,
        headers: CORS,
        body: JSON.stringify({ success: false, error: `Missing field: ${field}` }),
      };
    }
  }

  try {
    const accessToken = await getAccessToken();
    const calEvent    = buildEvent(booking);
    const result      = await createEvent(accessToken, calEvent);

    if (result.status === 200 || result.status === 201) {
      return {
        statusCode: 200,
        headers: CORS,
        body: JSON.stringify({
          success:  true,
          eventId:  result.body.id,
          htmlLink: result.body.htmlLink,
        }),
      };
    }

    console.error('Google Calendar API error:', result.body);
    return {
      statusCode: 502,
      headers: CORS,
      body: JSON.stringify({
        success: false,
        error:   'Google Calendar returned an error',
        details: result.body,
      }),
    };
  } catch (err) {
    console.error('Function error:', err.message);
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ success: false, error: err.message }),
    };
  }
};
