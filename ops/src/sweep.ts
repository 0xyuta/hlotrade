import { createPhoenixClient } from "@ellipsis-labs/rise";
import {
  createSolanaRpc,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionDecoder,
  getTransactionEncoder,
  signTransaction,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import type { Config } from "./config.js";
import {
  buildCreateAtaIdempotentIx,
  buildRecordBuybackIx,
  buildSplTransferCheckedIx,
  findAta,
  findMintPda,
  sendAndConfirmIxs,
} from "./hlo-program.js";
import { buildJupiterSwapTx, buildRaydiumCpmmSwapIx, quoteBuybackWithFallback, type SwapQuoteResult } from "./swap.js";

/** Phoenix charges 0.50 USDC per USDC withdrawal from a trader account. */
export const PHOENIX_WITHDRAW_FEE_MICRO_USDC = 500_000n;

export interface SweepReport {
  dryRun: boolean;
  phoenixCollateralMicroUsdc: bigint;
  withdrawnMicroUsdc: bigint;
  adminUsdcSent: bigint;
  buybackUsdcRouted: bigint;
  swapQuote: SwapQuoteResult | null;
  hloBought: bigint;
  hloBurned: bigint;
  hloToStakers: bigint;
  signatures: string[];
}

export function splitBuilderUsdc10_90(totalMicroUsdc: bigint): { admin: bigint; buyback: bigint } {
  const admin = totalMicroUsdc / 10n;
  return { admin, buyback: totalMicroUsdc - admin };
}

async function getAtaBalance(rpc: ReturnType<typeof createSolanaRpc>, ata: Address): Promise<bigint> {
  try {
    const res = await rpc.getTokenAccountBalance(ata, { commitment: "confirmed" }).send();
    return BigInt(res.value.amount);
  } catch {
    return 0n;
  }
}

/**
 * Runs the fee sweep & buyback cycle with strict signer isolation (Guardrail #2):
 * - `builderSigner` (`builder.json`): claims Flight escrow, withdraws builder USDC from Phoenix
 *   (strictly above Phoenix's 0.50 USDC fee and `SWEEP_MIN_USD` unless `sweepNow`), transfers
 *   10% admin USDC -> `treasuryAddress` and 90% buyback USDC -> `workerSigner`.
 * - `workerSigner` (`worker.json`): swaps USDC -> HLO via Jupiter (`api.jup.ag`) with direct
 *   Raydium CPMM `swap_base_input` fallback (enforcing `minOut`), then calls `record_buyback`
 *   (90% SPL burn / 10% staking rewards).
 */
export async function runSweepAndBuyback(args: {
  cfg: Config;
  rpc: ReturnType<typeof createSolanaRpc>;
  workerSigner: KeyPairSigner;
  builderSigner?: KeyPairSigner;
  sweepNow: boolean;
  dryRun: boolean;
}): Promise<SweepReport> {
  const { cfg, rpc, workerSigner, builderSigner, sweepNow, dryRun } = args;
  const signatures: string[] = [];
  let phoenixCollateralMicroUsdc = 0n;
  let withdrawnMicroUsdc = 0n;
  let adminUsdcSent = 0n;
  let buybackUsdcRouted = 0n;

  const hloMint = await findMintPda(cfg.programId);

  // ---------------- Step A: builder.json strictly handles Phoenix escrow/withdraw + 10/90 split ----------------
  if (builderSigner) {
    if (builderSigner.address !== cfg.builderAuthority) {
      throw new Error("BUILDER_KEYPAIR_PATH pubkey does not match BUILDER_AUTHORITY");
    }

    if (cfg.cluster === "mainnet-beta") {
      const phoenix = createPhoenixClient({
        apiUrl: cfg.phoenixApiUrl,
        rpcUrl: cfg.rpcUrl,
        exchangeMetadata: { stream: false },
      });

      try {
        await phoenix.exchange.ready();

        // Claim any T+1 pending Flight escrow fees (resting limit / conditional fills) signed strictly by builder.json
        if (cfg.escrowSenderAuthority && !dryRun) {
          try {
            const acceptIx = await phoenix.ixs.buildAcceptEscrowRequest({
              senderAuthority: cfg.escrowSenderAuthority as never,
              receiverAuthority: cfg.builderAuthority as never,
            });
            const sig = await sendAndConfirmIxs(rpc, builderSigner, [acceptIx], {
              computeUnits: 150_000,
              priorityMicroLamports: cfg.priorityMicroLamports,
              version: 0,
            });
            signatures.push(sig);
          } catch {
            // No pending escrow request ready to claim
          }
        }

        try {
          const snap = await phoenix.api.traders().getTraderStateSnapshot(cfg.builderAuthority as never, {
            traderPdaIndex: 0,
          });
          const cross = snap.snapshot?.subaccounts?.find((s: { subaccountIndex?: number }) => s.subaccountIndex === 0);
          const rawBal = Number((cross as { usdcBalance?: string | number; collateral?: string | number } | undefined)?.usdcBalance ?? 0);
          if (Number.isFinite(rawBal) && rawBal > 0) {
            phoenixCollateralMicroUsdc = BigInt(Math.floor(rawBal * 1_000_000));
          }
        } catch {
          // Builder trader account may have zero collateral or not yet hold a snapshot
        }

        const withdrawThreshold = sweepNow
          ? PHOENIX_WITHDRAW_FEE_MICRO_USDC + 100_000n // must strictly exceed 0.50 USDC withdraw fee
          : cfg.sweepMinMicroUsdc > PHOENIX_WITHDRAW_FEE_MICRO_USDC
            ? cfg.sweepMinMicroUsdc
            : PHOENIX_WITHDRAW_FEE_MICRO_USDC + 1_000_000n;

        if (phoenixCollateralMicroUsdc >= withdrawThreshold) {
          withdrawnMicroUsdc = phoenixCollateralMicroUsdc;
          if (!dryRun) {
            const w = await phoenix.ixs.buildWithdrawIxs({
              authority: cfg.builderAuthority as never,
              traderPdaIndex: 0,
              traderSubaccountIndex: 0,
              amount: withdrawnMicroUsdc,
            });
            const sig = await sendAndConfirmIxs(rpc, builderSigner, w.instructions, {
              computeUnits: 250_000,
              priorityMicroLamports: cfg.priorityMicroLamports,
              version: 0,
            });
            signatures.push(sig);
          }
        }
      } finally {
        phoenix.dispose();
      }
    }

    // Split accumulated wallet USDC held by builder.json above threshold (10% treasury, 90% worker buyback)
    const builderUsdcAta = await findAta(builderSigner.address, cfg.usdcMint);
    const walletUsdc = (await getAtaBalance(rpc, builderUsdcAta)) + (dryRun ? withdrawnMicroUsdc : 0n);
    const builderSweepThreshold = sweepNow ? 1n : cfg.sweepMinMicroUsdc;

    if (walletUsdc >= builderSweepThreshold && walletUsdc > 0n) {
      const { admin, buyback } = splitBuilderUsdc10_90(walletUsdc);
      adminUsdcSent = admin;
      buybackUsdcRouted = buyback;

      if (!dryRun) {
        const treasuryUsdcAta = await findAta(cfg.treasuryAddress, cfg.usdcMint);
        const workerUsdcAta = await findAta(workerSigner.address, cfg.usdcMint);
        const ixs = [
          buildCreateAtaIdempotentIx(builderSigner.address, cfg.treasuryAddress, cfg.usdcMint, treasuryUsdcAta),
          buildCreateAtaIdempotentIx(builderSigner.address, workerSigner.address, cfg.usdcMint, workerUsdcAta),
        ];
        if (admin > 0n) {
          ixs.push(
            buildSplTransferCheckedIx({
              source: builderUsdcAta,
              mint: cfg.usdcMint,
              destination: treasuryUsdcAta,
              authority: builderSigner.address,
              amount: admin,
              decimals: 6,
            }),
          );
        }
        if (buyback > 0n) {
          ixs.push(
            buildSplTransferCheckedIx({
              source: builderUsdcAta,
              mint: cfg.usdcMint,
              destination: workerUsdcAta,
              authority: builderSigner.address,
              amount: buyback,
              decimals: 6,
            }),
          );
        }
        const sig = await sendAndConfirmIxs(rpc, builderSigner, ixs, {
          priorityMicroLamports: cfg.priorityMicroLamports,
        });
        signatures.push(sig);
      }
    }
  }

  // ---------------- Step B: worker.json strictly handles buyback swap + record_buyback ----------------
  const workerUsdcAta = await findAta(workerSigner.address, cfg.usdcMint);
  const workerHloAta = await findAta(workerSigner.address, hloMint);
  const workerUsdcBal = (await getAtaBalance(rpc, workerUsdcAta)) + (dryRun ? buybackUsdcRouted : 0n);

  let swapQuote: SwapQuoteResult | null = null;
  let hloBought = 0n;
  let hloBurned = 0n;
  let hloToStakers = 0n;

  const buyThreshold = sweepNow ? 1n : cfg.minBuyMicroUsdc;
  if (workerUsdcBal >= buyThreshold) {
    swapQuote = await quoteBuybackWithFallback({
      jupiterApiUrl: cfg.jupiterApiUrl,
      jupiterApiKey: cfg.jupiterApiKey,
      raydiumPool: cfg.raydiumPool,
      getTokenBalance: (vault) => getAtaBalance(rpc, vault),
      inputMint: cfg.usdcMint,
      outputMint: hloMint,
      amountIn: workerUsdcBal,
      slippageBps: cfg.slippageBps,
    });

    if (dryRun) {
      hloBought = swapQuote.expectedOut;
      hloToStakers = hloBought / 10n;
      hloBurned = hloBought - hloToStakers;
    } else {
      const hloBefore = await getAtaBalance(rpc, workerHloAta);

      if (swapQuote.venue === "jupiter") {
        const b64Tx = await buildJupiterSwapTx({
          apiUrl: cfg.jupiterApiUrl!,
          apiKey: cfg.jupiterApiKey,
          userPublicKey: workerSigner.address,
          quoteResponse: swapQuote.jupiterQuote,
        });
        const txBytes = getBase64Encoder().encode(b64Tx);
        const decodedTx = getTransactionDecoder().decode(txBytes);
        const signedTx = await signTransaction([workerSigner.keyPair], decodedTx);
        const wireB64 = getBase64Decoder().decode(getTransactionEncoder().encode(signedTx));
        const sig = await rpc
          .sendTransaction(wireB64 as never, { encoding: "base64", preflightCommitment: "confirmed" })
          .send();
        for (let i = 0; i < 80; i++) {
          const st = await rpc.getSignatureStatuses([sig], { searchTransactionHistory: true }).send();
          const s = st.value[0];
          if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) {
            if (s.err) throw new Error(`Jupiter swap tx failed: ${JSON.stringify(s.err)}`);
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        signatures.push(String(sig));
      } else {
        const createHloAta = buildCreateAtaIdempotentIx(workerSigner.address, workerSigner.address, hloMint, workerHloAta);
        const swapIx = await buildRaydiumCpmmSwapIx({
          payer: workerSigner.address,
          pool: cfg.raydiumPool!,
          inputMint: cfg.usdcMint,
          outputMint: hloMint,
          userInputAta: workerUsdcAta,
          userOutputAta: workerHloAta,
          amountIn: workerUsdcBal,
          minOut: swapQuote.minOut,
        });
        const sig = await sendAndConfirmIxs(rpc, workerSigner, [createHloAta, swapIx], {
          computeUnits: 250_000,
          priorityMicroLamports: cfg.priorityMicroLamports,
        });
        signatures.push(sig);
      }

      const hloAfter = await getAtaBalance(rpc, workerHloAta);
      hloBought = hloAfter - hloBefore;
      if (hloBought < swapQuote.minOut) {
        throw new Error(`buyback received ${hloBought} HLO, below minOut ${swapQuote.minOut}`);
      }
      if (hloBought > 0n) {
        hloToStakers = hloBought / 10n;
        hloBurned = hloBought - hloToStakers;
        const recordIx = await buildRecordBuybackIx({
          payer: workerSigner.address,
          amount: hloBought,
          programId: cfg.programId,
        });
        const sig = await sendAndConfirmIxs(rpc, workerSigner, [recordIx], {
          priorityMicroLamports: cfg.priorityMicroLamports,
        });
        signatures.push(sig);
      }
    }
  }

  return {
    dryRun,
    phoenixCollateralMicroUsdc,
    withdrawnMicroUsdc,
    adminUsdcSent,
    buybackUsdcRouted,
    swapQuote,
    hloBought,
    hloBurned,
    hloToStakers,
    signatures,
  };
}
