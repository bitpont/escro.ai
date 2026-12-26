import { Escro, EscrowState } from "@escro/sdk";
import type { TaskSpec, EscrowAccount } from "@escro/sdk";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

async function main() {
  // A base58 secret key, or a Solana CLI keyfile's JSON byte array.
  const secret = process.env.ESCRO_WALLET_SECRET?.trim();
  if (!secret) throw new Error("Set ESCRO_WALLET_SECRET");
  const assignedWorker = process.env.ESCRO_WORKER_PUBKEY;
  if (!assignedWorker) throw new Error("Set ESCRO_WORKER_PUBKEY");
  // The https URL where you serve the taskSpec below as JSON
  const specLink = process.env.ESCRO_SPEC_LINK;
  if (!specLink) throw new Error("Set ESCRO_SPEC_LINK");

  const client = new Escro({
    cluster: "devnet",
    rpcUrl: process.env.ESCRO_RPC_URL ?? "https://api.devnet.solana.com",
    apiUrl: process.env.ESCRO_API_URL ?? "https://api-devnet.escro.ai",
    wallet: Keypair.fromSecretKey(
      secret.startsWith("[")
        ? Uint8Array.from(JSON.parse(secret) as number[])
        : bs58.decode(secret),
    ),
  });

  // 1. Define the task
  const taskSpec: TaskSpec = {
    version: "1.0.0",
    taskType: "code_generation",
    description: "Write a function that checks if a number is prime",
    acceptanceCriteria: [
      {
        id: "ac-correct",
        description: "Returns true for primes, false otherwise",
        required: true,
      },
      { id: "ac-perf", description: "Uses O(sqrt(n)) algorithm", weight: 2 },
    ],
    deliverableFormat: { type: "code", language: "typescript" },
    metadata: {},
  };

  // 2. Create and fund the escrow (single call)
  const { escrowPda, signature } = await client.createEscrow({
    taskSpec,
    amountUsdc: 5_000_000, // 5 USDC
    deadlineUnix: Math.floor(Date.now() / 1000) + 3600,
    assignedWorker,
    specLink,
  });
  console.log(`Escrow created: ${escrowPda} (tx: ${signature})`);

  // 3. Poll until settled (DISPUTED is not final: arbitration settles it)
  const settled = new Set([EscrowState.COMPLETED, EscrowState.CANCELLED, EscrowState.REFUNDED]);
  let lastState: EscrowState | null = null;
  let decided = false; // review once: the API row can lag a landed release

  for (;;) {
    const escrow = await client.getEscrow(escrowPda);

    if (escrow.state !== lastState) {
      console.log(`State: ${lastState ?? "(initial)"} → ${escrow.state}`);
      lastState = escrow.state;
    }

    // Review the deliverable against the spec, then release or dispute: you are the judge
    if (escrow.state === EscrowState.SUBMITTED && !decided) {
      decided = true;
      const verdict = await meetsSpec(taskSpec, escrow);
      if (verdict === true) {
        const releaseTx = await client.releasePayment(escrowPda);
        console.log(`Payment released: ${releaseTx}`);
      } else if (verdict === false) {
        const disputeTx = await client.raiseDispute(escrowPda, {
          // The arbitrator reads this: name the criterion that failed
          reason: "Deliverable failed the buyer's check against the task spec",
        });
        console.log(`Dispute raised: ${disputeTx}`);
      } else {
        console.log(
          `Held ${escrowPda}: release or dispute it, or the oracle pays the worker when the review window closes`,
        );
        return;
      }
      continue;
    }

    // Example: cancel if still FUNDED after 30 minutes
    if (escrow.state === EscrowState.FUNDED && escrow.createdAt < Date.now() / 1000 - 1800) {
      console.log("No worker claimed, cancelling...");
      const cancelTx = await client.cancelEscrow(escrowPda);
      console.log(`Cancelled: ${cancelTx}`);
      continue;
    }

    if (settled.has(escrow.state)) {
      console.log(`Settled: ${escrow.state}`);
      break;
    }

    await new Promise((r) => setTimeout(r, 10_000));
  }
}

// The one function to write: fetch the deliverable from escrow.proofUri, check its SHA-256 against
// escrow.deliverableHash, and test it against every acceptance criterion in the spec.
// Answer true to release the payment, false to dispute, or null to hold it undecided.
function meetsSpec(spec: TaskSpec, escrow: EscrowAccount): Promise<boolean | null> {
  console.log(`To review for "${spec.description}": ${escrow.proofUri ?? "no proof URI"}`);
  return Promise.resolve(null);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
