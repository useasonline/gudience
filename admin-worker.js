// ADD THIS to your existing Cloudflare Worker (do not delete your current code).
// Assumes: D1 binding is env.DB, table is "videos".
// Secrets: ADMIN_KEY (required), YT_API_KEY (needed for the channel logo)
// Replaces the earlier version of this code. New columns are created automatically.

const ADMIN_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

const reply = (body, status = 200) =>
  Response.json(body, { status, headers: ADMIN_CORS });

function youTubeId(value) {
  const text = String(value || "").trim();
  const m = text.match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/|\/live\/)([\w-]{11})/);
  const id = m ? m[1] : text;
  return /^[\w-]{11}$/.test(id) ? id : null;
}

async function addColumns(env) {
  const columns = ["thumbnail_url TEXT", "start_time INTEGER DEFAULT 0", "skips TEXT",
    "channel_name TEXT", "channel_logo TEXT", "channel_url TEXT"];
  for (const column of columns) {
    try {
      await env.DB.prepare(`ALTER TABLE videos ADD COLUMN ${column}`).run();
    } catch (err) {
      if (!/duplicate column/i.test(err.message)) throw err;
    }
  }
}

// Detects the YouTuber's name, logo and channel link
async function getChannel(videoId, env) {
  try {
    if (env.YT_API_KEY) {
      const api = "https://www.googleapis.com/youtube/v3";
      const video = await (await fetch(`${api}/videos?part=snippet&id=${videoId}&key=${env.YT_API_KEY}`)).json();
      const channelId = video.items?.[0]?.snippet?.channelId;
      if (channelId) {
        const channel = await (await fetch(`${api}/channels?part=snippet&id=${channelId}&key=${env.YT_API_KEY}`)).json();
        const info = channel.items?.[0]?.snippet;
        if (info) return {
          name: info.title,
          logo: info.thumbnails?.default?.url || "",
          url: `https://www.youtube.com/channel/${channelId}`
        };
      }
    }
    // Without an API key: name and link only
    const link = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
    const data = await (await fetch(`https://www.youtube.com/oembed?url=${link}&format=json`)).json();
    return { name: data.author_name || "", logo: "", url: data.author_url || "" };
  } catch (err) {
    return { name: "", logo: "", url: "" };
  }
}

async function handleAdmin(request, env) {
  if (new URL(request.url).pathname !== "/api/admin/videos") return null;
  if (request.method === "OPTIONS") return new Response(null, { headers: ADMIN_CORS });
  if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  if (!env.ADMIN_KEY || request.headers.get("Authorization") !== `Bearer ${env.ADMIN_KEY}`) {
    return reply({ error: "Wrong admin password" }, 401);
  }

  try {
    const data = await request.json();
    const title = String(data.title || "").trim();
    const category = String(data.category || "").trim();
    const description = String(data.description || "").trim();
    const thumbnail = String(data.thumbnail_url || "").trim();
    const id = youTubeId(data.youtube_id);

    if (!title || !category || !id) {
      return reply({ error: "Title, category and a valid YouTube link are required" }, 400);
    }
    if (thumbnail && !/^https:\/\/\S+$/.test(thumbnail)) {
      return reply({ error: "Thumbnail link must start with https://" }, 400);
    }

    const start = Math.max(0, Math.floor(Number(data.start_time) || 0));
    const skips = Array.isArray(data.skips) ? data.skips : [];
    const valid = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && p[0] >= 0 && p[1] > p[0];
    if (!skips.every(valid)) return reply({ error: "A skip part has a wrong time" }, 400);

    await addColumns(env);
    const channel = await getChannel(id, env);
    const values = [title, category, description, id, thumbnail, start, JSON.stringify(skips),
      channel.name, channel.logo, channel.url];
    const names = ["title", "category", "description", "youtube_id", "thumbnail_url", "start_time",
      "skips", "channel_name", "channel_logo", "channel_url"];

    if (data.id) {
      await env.DB.prepare(`UPDATE videos SET ${names.map(n => n + " = ?").join(", ")} WHERE id = ?`)
        .bind(...values, data.id).run();
    } else {
      await env.DB.prepare(`INSERT INTO videos (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
        .bind(...values).run();
    }

    return reply({ success: true }, 201);
  } catch (err) {
    return reply({ error: err.message }, 500);
  }
}

/* Then add the two marked lines at the TOP of your existing fetch:

export default {
  async fetch(request, env, ctx) {
    const adminResponse = await handleAdmin(request, env);   // <-- add
    if (adminResponse) return adminResponse;                 // <-- add

    // ...your existing code stays here...
  }
};
*/
