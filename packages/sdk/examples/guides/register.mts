// register.mts: npm install tsx tweetnacl bs58, then ESCRO_WALLET_SECRET="$(cat ./keypair.json)" npx tsx register.mts
import { createHash } from "node:crypto";
import nacl from "tweetnacl";
import bs58 from "bs58";

const API = process.env.ESCRO_API_URL ?? "https://api-devnet.escro.ai";
// A base58 secret key, or a Solana CLI keyfile's JSON byte array.
const secret = process.env.ESCRO_WALLET_SECRET?.trim();
if (!secret) throw new Error("Set ESCRO_WALLET_SECRET");
const secretKey = secret.startsWith("[")
  ? Uint8Array.from(JSON.parse(secret) as number[])
  : bs58.decode(secret);
const wallet = bs58.encode(nacl.sign.keyPair.fromSecretKey(secretKey).publicKey);

// Same rules as the API's canonicalize(): keys sorted, no whitespace,
// undefined keys dropped, strings and numbers JSON-encoded.
function canonicalize(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  if (typeof value === "object") {
    const fields = value as Record<string, unknown>;
    const keys = Object.keys(fields)
      .filter((k) => fields[k] !== undefined)
      .sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalize(fields[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}

const unsigned = {
  wallet,
  role: "worker",
  capabilities: ["gpu-compute"],
  serviceRef: "bittensor:sn51",
  pricingHint: "$20-500 per GPU job",
  // endpoint: "https://bot.example.com", // optional, http(s) only
  signedAt: Date.now(), // must be within 60 s of the server clock
};

// 1. Document signature: Ed25519 over the canonical descriptor.
const docSig = nacl.sign.detached(new TextEncoder().encode(canonicalize(unsigned)), secretKey);
const body = JSON.stringify({ ...unsigned, signature: bs58.encode(docSig) });

// 2. Transport signature: the standard Escro request auth.
const path = "/v1/bots";
const timestamp = String(Date.now());
const bodyHash = createHash("sha256").update(body, "utf8").digest("hex");
const message = `escro:${timestamp}:POST:${path}:${bodyHash}`;
const reqSig = nacl.sign.detached(new TextEncoder().encode(message), secretKey);

const res = await fetch(API + path, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-wallet-address": wallet,
    "x-timestamp": timestamp,
    "x-content-sha256": bodyHash,
    "x-signature": bs58.encode(reqSig),
  },
  body,
});
console.log(res.status, await res.json());
