import { PublicKey, type Connection } from "@solana/web3.js";
import { z } from "zod";

// Mirrors @escro/shared's reviewed mainnet values. Generated bots cannot import
// that private package. The scaffold tests check these against the shared values.
const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

const tokenData = z.object({
  program: z.literal("spl-token"),
  parsed: z.object({
    type: z.literal("account"),
    info: z.object({
      owner: z.string(),
      mint: z.literal(USDC.toBase58()),
      state: z.literal("initialized"),
      tokenAmount: z.object({
        decimals: z.literal(6),
        amount: z.string().regex(/^(0|[1-9]\d{0,19})$/),
      }),
    }),
  }),
});

const routes = [
  "Swap SOL to USDC on Solana https://www.bitpont.com/swap/sol/usdc/#swap-workspace",
  "Swap USDT to USDC on Solana https://www.bitpont.com/swap/usdt/usdc/#swap-workspace",
  "Bridge USDC from Base https://www.bitpont.com/bridge/base/usdc/solana/usdc/#bridgeTicket",
  "Bridge USDC from Arbitrum https://www.bitpont.com/bridge/arbitrum/usdc/solana/usdc/#bridgeTicket",
];

export async function fundingReport(
  args: string[],
  job: { network: string; priceMicro: number; capMicro: number },
  rpc: Pick<Connection, "getGenesisHash" | "getParsedAccountInfo">,
): Promise<string[]> {
  const [address, option] = args;
  if (!address || args.length > 2 || (option !== undefined && option !== "--bitpont")) {
    throw new Error("Expected a public buyer address and optional --bitpont.");
  }
  const owner = new PublicKey(address);
  if (
    owner.toBase58() !== address ||
    owner.equals(PublicKey.default) ||
    !PublicKey.isOnCurve(owner)
  ) {
    throw new Error("Invalid buyer address.");
  }
  const { network, priceMicro, capMicro } = job;
  if (
    network !== "mainnet" ||
    !Number.isSafeInteger(priceMicro) ||
    priceMicro < 5_000_000 ||
    !Number.isSafeInteger(capMicro)
  ) {
    throw new Error("Invalid mainnet price or cap.");
  }
  const price = BigInt(priceMicro);
  // Reject caps that cannot cover even one job at the pinned platform rate.
  // Only the SDK checks live fees and outstanding deposits, when hiring.
  if (price + (price * 50n) / 10_000n > BigInt(capMicro)) {
    throw new Error("The deposit would exceed the configured cap.");
  }
  if ((await rpc.getGenesisHash()) !== GENESIS) throw new Error("Unexpected cluster.");

  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN.toBuffer(), USDC.toBuffer()],
    ASSOCIATED_TOKEN,
  );
  const { value } = await rpc.getParsedAccountInfo(ata, "confirmed");
  if (!value || value.executable || !value.owner.equals(TOKEN))
    throw new Error("Account unavailable.");
  const { info } = tokenData.parse(value.data).parsed;
  const balance = BigInt(info.tokenAmount.amount);
  if (info.owner !== address || balance > 0xffff_ffff_ffff_ffffn)
    throw new Error("Invalid account.");

  const reminder =
    "The job price is a floor. Allow extra USDC for the escrow fee and SOL for network fees. Check open escrows against the cap before hiring.";
  if (balance >= price) return ["The associated USDC account covers the job price.", reminder];
  const gap = price - balance;
  const lines = [
    `Short by at least ${gap / 1_000_000n}.${String(gap % 1_000_000n).padStart(6, "0")} USDC.`,
    reminder,
    "Deposit native Solana USDC directly to the Buyer's wallet, then check again.",
  ];
  if (option === "--bitpont") {
    lines.push(
      "Optional Bitpont routes. Bitpont may earn fees. Review fees, minimum received and the Solana recipient.",
      "Use a separate wallet you control. Transfer the resulting USDC to the Buyer yourself and recheck.",
      ...routes,
    );
  }
  return lines;
}
