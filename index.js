import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion
} from "@whiskeysockets/baileys";
import pino from "pino";
import { Boom } from "@hapi/boom";
import util from "util";

import { useInMemoryAuthState } from "./src/useInMemoryAuthState.js";
const PORT = Number(process.env.PORT) || 3000;

function startServer() {
  Bun.serve({
    port: PORT,
    fetch(req) {
      return Response.json({ ok: true });
    },
  });

  console.log(`HTTP server running on port ${PORT} (Bun)`);
}

async function bunExec(command) {
  const proc = Bun.spawn(["sh", "-c", command], {
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(stderr || `Process exited with code ${exitCode}`);
  }

  return stdout || stderr || "No output";
}

async function startSocket() {
  const { state, saveCreds, clearState } = await useInMemoryAuthState();
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    browser: Browsers.macOS("Edge"),
    connectTimeoutMs: 20_000,
    keepAliveIntervalMs: 5_000,
    logger: pino({ level: "silent" }),
    defaultQueryTimeoutMs: 15_000,
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  if (!sock.authState.creds.registered) {
    await Bun.sleep(1000);
    try {
      const code = await sock.requestPairingCode(process.env.PHONE_NUMBER, "VRYPTBOT");
      console.log("PAIRING CODE:", code);
    } catch (err) {
      console.error("message:", err);
    }
  }

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === "close") {
      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

      console.log("Connection closed, status:", statusCode);

      if (statusCode === DisconnectReason.loggedOut) {
        console.log("Logged out, clearing session...");
        await clearState();
      }

      if (shouldReconnect) {
        setTimeout(() => startSocket(), 3000);
      }
    }

    if (connection === "open") {
      console.log("Connected:", sock.user?.id);
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      if (!msg.message || !msg.key.fromMe) continue;

      const from = msg.key.remoteJid;
      const body =
        msg.message?.conversation ||
        msg.message?.extendedTextMessage?.text ||
        msg.message?.imageMessage?.caption ||
        msg.message?.videoMessage?.caption ||
        "";

      if (!body) continue;

      console.log(`[${from}] ${body}`);
      await handleMessage(sock, msg, from, body);
    }
  });
}

async function handleMessage(sock, msg, from, body) {
  const text  = body.trim();
  const lower = text.toLowerCase();

  if (lower.startsWith(">")) {
    try {
      const result = await eval(text.slice(1).trim());
      const output = util.inspect(result, { depth: 10 });
      await sock.sendMessage(from, { text: output }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(from, { text: String(err) }, { quoted: msg });
    }
    return;
  }

  if (lower.startsWith("$")) {
    try {
      const output = await bunExec(text.slice(1).trim());
      await sock.sendMessage(from, { text: output }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(from, { text: err.message }, { quoted: msg });
    }
    return;
  }
}

startServer();
startSocket().catch(console.error);
