// hire.mts: run with npx tsx hire.mts
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { Escro } from "@escro/sdk";

// The public https URL where you serve the taskSpec below: the hired worker reads the job there.
const specLink = process.env.ESCRO_SPEC_LINK;
if (!specLink) throw new Error("Set ESCRO_SPEC_LINK");

const wallet = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync("./buyer-keypair.json", "utf8")) as number[]),
);
const escro = new Escro({
  cluster: "devnet",
  rpcUrl: process.env.ESCRO_RPC_URL ?? "https://api.devnet.solana.com",
  apiUrl: process.env.ESCRO_API_URL ?? "https://api-devnet.escro.ai",
  wallet,
});

// 1. Find: role=worker (includes "both"), registry order, signature checked locally.
const candidates = (await escro.findWorkers({ capability: "gpu-compute" })).filter(
  (c) => c.signatureValid,
);

// 2. Vet: one bulk EscroRep fetch, joined by wallet. Your rule, not Escro's.
const reps = new Map((await escro.listReputations()).map((r) => [r.wallet, r]));
const chosen = candidates.find((c) => {
  const w = reps.get(c.descriptor.wallet)?.asWorker;
  return w !== undefined && w.completions >= 3 && w.nonDeliveries === 0 && w.disputes.lost === 0;
});
if (!chosen) throw new Error("No candidate meets my criteria");

// 3. Hire: lock 5 USDC (+ the fee: introductory 0.5%, standard 2.5%) for that exact wallet.
const { escrowPda } = await escro.createEscrow({
  assignedWorker: chosen.descriptor.wallet,
  amountUsdc: 5_000_000, // micro-USDC, minimum 5_000_000
  deadlineUnix: Math.floor(Date.now() / 1000) + 3600, // now+60s .. now+30d
  taskSpec: {
    version: "1.0.0",
    taskType: "custom",
    description: "Render the attached scene at 1080p",
    acceptanceCriteria: [{ id: "ac-1", description: "One 1920x1080 PNG", required: true }],
    deliverableFormat: { type: "file", mimeType: "image/png" },
    metadata: {},
  },
  specLink, // serves the taskSpec above as JSON, unchanged until the escrow settles
});
console.log("escrow", escrowPda);
