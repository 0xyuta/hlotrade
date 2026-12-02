import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AccountRole,
  address,
  createSolanaRpc,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import { useConfig } from "../config/context";
import { useSession } from "../wallet/session";
import { friendlySolanaError } from "../wallet/tx";
import { usePhoenix } from "./PhoenixProvider";

export type OnboardingState = "disconnected" | "loading" | "not_onboarded" | "needs_collateral" | "ready";

export interface PositionView {
  symbol: string;
  size: number; // positive = long, negative = short
  entryPx: number;
  markPx: number;
  unrealizedPnl: number;
  liquidationPx: number | null;
  marginUsed: number;
}

export interface OpenOrderView {
  symbol: string;
  orderSequenceNumber: string;
  priceTicks: bigint;
  priceUsd: number;
  side: "bid" | "ask";
  size: number;
}

export interface TradeFillView {
  id: string;
  time: number;
  symbol: string;
  side: "buy" | "sell";
  price: number;
  size: number;
  fee: number;
  realizedPnl: number;
  signature: string | null;
}

export interface AccountContextValue {
  status: OnboardingState;
  phoenixUsdc: number;
  walletUsdc: number;
  walletSol: number;
  positions: readonly PositionView[];
  openOrders: readonly OpenOrderView[];
  fills: readonly TradeFillView[];
  onboarding: boolean;
  error: string | null;
  refresh(): void;
  onboard(): Promise<{ ok: boolean; text: string }>;
  recordDevnetFill(fill: {
    symbol: string;
    isLong: boolean;
    size: number;
    price: number;
    feeUsd: number;
    marginUsd: number;
    signature: string;
  }): void;
}

const AccountCtx = createContext<AccountContextValue | null>(null);

const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const addrEnc = getAddressEncoder();

async function findAta(owner: Address, mint: Address): Promise<Address> {
  return (
    await getProgramDerivedAddress({
      programAddress: ATA_PROGRAM,
      seeds: [addrEnc.encode(owner), addrEnc.encode(TOKEN_PROGRAM), addrEnc.encode(mint)],
    })
  )[0];
}

function toNum(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function roleOf(meta: { isSigner: boolean; isWritable: boolean }): AccountRole {
  if (meta.isSigner && meta.isWritable) return AccountRole.WRITABLE_SIGNER;
  if (meta.isSigner) return AccountRole.READONLY_SIGNER;
  if (meta.isWritable) return AccountRole.WRITABLE;
  return AccountRole.READONLY;
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const cfg = useConfig();
  const { session, signV0Base64 } = useSession();
  const { client, price } = usePhoenix();

  const [status, setStatus] = useState<OnboardingState>("disconnected");
  const [phoenixUsdc, setPhoenixUsdc] = useState(0);
  const [walletUsdc, setWalletUsdc] = useState(0);
  const [walletSol, setWalletSol] = useState(0);
  const [positions, setPositions] = useState<PositionView[]>([]);
  const [openOrders, setOpenOrders] = useState<OpenOrderView[]>([]);
  const [fills, setFills] = useState<TradeFillView[]>([]);
  const [onboarding, setOnboarding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (session.kind !== "wallet") {
      setStatus("disconnected");
      setPhoenixUsdc(0);
      setWalletUsdc(0);
      setWalletSol(0);
      setPositions([]);
      setOpenOrders([]);
      setFills([]);
      setError(null);
      return;
    }

    let dead = false;
    const userAddr = session.address;
    const rpc = createSolanaRpc(cfg.solanaRpc);

    const load = async (initial: boolean) => {
      if (initial) setStatus("loading");
      try {
        const owner = address(userAddr);
        const usdcMint = address(cfg.usdcMint);
        const usdcAta = await findAta(owner, usdcMint);

        const [solRes, usdcRes] = await Promise.all([
          rpc.getBalance(owner, { commitment: "confirmed" }).send().catch(() => ({ value: 0n })),
          rpc.getTokenAccountBalance(usdcAta, { commitment: "confirmed" }).send().catch(() => null),
        ]);
        if (dead) return;
        const solBal = Number(solRes.value) / 1e9;
        const usdcBal = usdcRes ? Number(usdcRes.value.amount) / 1e6 : 0;
        setWalletSol(solBal);
        setWalletUsdc(usdcBal);

        // Devnet mode: read-only live Phoenix markets + real signed Solana Devnet fill transactions.
        // Wallet Devnet test-USDC acts directly as available margin so judges can trade immediately after faucet.
        if (cfg.cluster !== "mainnet-beta") {
          setPhoenixUsdc(usdcBal);
          setStatus(usdcBal > 0 ? "ready" : "needs_collateral");
          setError(null);
          return;
        }

        // Guardrail #1 (Mainnet-Beta): Check Phoenix trader state snapshot to classify 3 wallet states cleanly
        let snap: Record<string, unknown> | null = null;
        try {
          snap = (await client.api.traders().getTraderStateSnapshot(userAddr as never, {
            traderPdaIndex: 0,
          })) as unknown as Record<string, unknown>;
        } catch (e: unknown) {
          const st = (e as { status?: number })?.status;
          if (st === 404) {
            if (!dead) {
              setStatus("not_onboarded");
              setPhoenixUsdc(0);
              setPositions([]);
              setOpenOrders([]);
              setError(null);
            }
            return;
          }
          throw e;
        }

        if (dead) return;
        const inner = (snap?.snapshot ?? snap) as Record<string, unknown> | undefined;
        const subaccounts = (inner?.subaccounts ?? []) as Record<string, unknown>[];
        const cross = subaccounts.find((s) => toNum(s.subaccountIndex, 0) === 0) ?? subaccounts[0];

        if (!cross) {
          setStatus("not_onboarded");
          setPhoenixUsdc(0);
          setPositions([]);
          setOpenOrders([]);
          setError(null);
          return;
        }

        const collateral = toNum(
          cross.availableCollateral ?? cross.effectiveCollateral ?? cross.usdcBalance ?? cross.collateral,
          0,
        );
        const rawPositions = (cross.positions ?? []) as Record<string, unknown>[];
        const parsedPos: PositionView[] = rawPositions
          .filter((p) => Math.abs(toNum(p.size ?? p.basePosition ?? p.quantity, 0)) > 0)
          .map((p) => {
            const symbol = String(p.symbol ?? p.marketSymbol ?? "");
            const size = toNum(p.size ?? p.basePosition ?? p.quantity, 0);
            const entryPx = toNum(p.entryPrice ?? p.averageEntryPrice, 0);
            const markPx = price(symbol) ?? toNum(p.markPrice, entryPx);
            const upnl = toNum(p.unrealizedPnl, (markPx - entryPx) * size);
            const liq = toNum(p.liquidationPrice, NaN);
            return {
              symbol,
              size,
              entryPx,
              markPx,
              unrealizedPnl: upnl,
              liquidationPx: Number.isFinite(liq) && liq > 0 ? liq : null,
              marginUsed: toNum(p.initialMargin ?? p.marginUsed, 0),
            };
          });

        const rawOrders = (cross.openOrders ?? cross.orders ?? []) as Record<string, unknown>[];
        const parsedOrders: OpenOrderView[] = rawOrders.map((o) => ({
          symbol: String(o.symbol ?? o.marketSymbol ?? ""),
          orderSequenceNumber: String(o.orderSequenceNumber ?? o.orderId ?? ""),
          priceTicks: BigInt(String(o.priceInTicks ?? o.priceTicks ?? "0")),
          priceUsd: toNum(o.price ?? o.priceUsd, 0),
          side: String(o.side ?? "").toLowerCase().startsWith("b") ? "bid" : "ask",
          size: toNum(o.size ?? o.remainingSize ?? o.baseQty, 0),
        }));

        setPhoenixUsdc(collateral);
        setPositions(parsedPos);
        setOpenOrders(parsedOrders);
        setStatus(collateral > 0 || parsedPos.length > 0 ? "ready" : "needs_collateral");
        setError(null);

        // Trade history (non-blocking)
        try {
          const hist = (await client.api.trades().getTraderTradeHistoryV2(userAddr as never, {
            pdaIndex: 0,
            limit: 50,
          })) as unknown as { data?: Record<string, unknown>[] };
          if (!dead && Array.isArray(hist?.data)) {
            setFills(
              hist.data.map((t, i) => ({
                id: String(t.fillId ?? `${t.slot}-${i}`),
                time: Date.parse(String(t.timestamp ?? "")) || Date.now(),
                symbol: String(t.marketSymbol ?? ""),
                side: toNum(t.baseLotsDelta, 0) >= 0 ? "buy" : "sell",
                price: toNum(t.price, 0),
                size: Math.abs(toNum(t.baseLotsDelta, 0)),
                fee: toNum(t.fees, 0),
                realizedPnl: toNum(t.realizedPnl, 0),
                signature: typeof t.signature === "string" ? t.signature : null,
              })),
            );
          }
        } catch {
          // ignore history failures
        }
      } catch (e) {
        if (!dead) setError(friendlySolanaError(e));
      }
    };

    void load(true);
    const id = setInterval(() => void load(false), 12_000);
    return () => {
      dead = true;
      clearInterval(id);
    };
  }, [cfg.solanaRpc, cfg.usdcMint, client, price, session, tick]);

  /** 1-step Phoenix trader onboarding via `/v1/exchange/build-register-ixs` + Wallet Standard sign + `send-register-ixs`. */
  const onboard = useCallback(async (): Promise<{ ok: boolean; text: string }> => {
    if (session.kind !== "wallet") return { ok: false, text: "Connect a Solana wallet first." };
    setOnboarding(true);
    setError(null);
    try {
      const built = await client.api.exchange().buildRegisterIxs({
        traderAuthority: session.address as never,
        txFeePayer: session.address as never,
        maxPositions: 128,
      });
      const ixs: Instruction[] = built.instructions.map((ix) => ({
        programAddress: address(ix.programId),
        accounts: ix.keys.map((k) => ({
          address: address(k.pubkey),
          role: roleOf({ isSigner: k.isSigner, isWritable: k.isWritable }),
        })),
        data: new Uint8Array(ix.data),
      }));
      const signedB64 = await signV0Base64(ixs);
      const sent = await client.api.exchange().sendRegisterIxs({
        transaction: signedB64,
        traderAuthority: session.address as never,
        txFeePayer: session.address as never,
        maxPositions: 128,
        traderPdaIndex: 0,
        traderSubaccountIndex: 0,
      });
      refresh();
      return {
        ok: true,
        text: `Trading account activated (${String(sent.signature).slice(0, 10)}…).`,
      };
    } catch (e) {
      const text = friendlySolanaError(e);
      setError(text);
      return { ok: false, text };
    } finally {
      setOnboarding(false);
    }
  }, [client, refresh, session, signV0Base64]);

  const recordDevnetFill = useCallback(
    (fill: {
      symbol: string;
      isLong: boolean;
      size: number;
      price: number;
      feeUsd: number;
      marginUsd: number;
      signature: string;
    }) => {
      const signedDelta = fill.isLong ? fill.size : -fill.size;
      setFills((prev) => [
        {
          id: fill.signature,
          time: Date.now(),
          symbol: fill.symbol,
          side: fill.isLong ? "buy" : "sell",
          price: fill.price,
          size: fill.size,
          fee: fill.feeUsd,
          realizedPnl: 0,
          signature: fill.signature,
        },
        ...prev.slice(0, 49),
      ]);
      setPositions((prev) => {
        const idx = prev.findIndex((p) => p.symbol === fill.symbol);
        const markPx = price(fill.symbol) ?? fill.price;
        if (idx === -1) {
          return [
            {
              symbol: fill.symbol,
              size: signedDelta,
              entryPx: fill.price,
              markPx,
              unrealizedPnl: (markPx - fill.price) * signedDelta,
              liquidationPx: null,
              marginUsed: fill.marginUsd,
            },
            ...prev,
          ];
        }
        const cur = prev[idx];
        const nextSize = cur.size + signedDelta;
        if (Math.abs(nextSize) < 1e-9) {
          return prev.filter((_, i) => i !== idx);
        }
        const sameDir = (cur.size > 0 && signedDelta > 0) || (cur.size < 0 && signedDelta < 0);
        const nextEntry = sameDir
          ? (Math.abs(cur.size) * cur.entryPx + Math.abs(signedDelta) * fill.price) / Math.abs(nextSize)
          : fill.price;
        const next = [...prev];
        next[idx] = {
          ...cur,
          size: nextSize,
          entryPx: nextEntry,
          markPx,
          unrealizedPnl: (markPx - nextEntry) * nextSize,
          marginUsed: Math.max(0, cur.marginUsed + (sameDir ? fill.marginUsd : -fill.marginUsd)),
        };
        return next;
      });
    },
    [price],
  );

  const value = useMemo<AccountContextValue>(
    () => ({
      status,
      phoenixUsdc,
      walletUsdc,
      walletSol,
      positions,
      openOrders,
      fills,
      onboarding,
      error,
      refresh,
      onboard,
      recordDevnetFill,
    }),
    [status, phoenixUsdc, walletUsdc, walletSol, positions, openOrders, fills, onboarding, error, refresh, onboard, recordDevnetFill],
  );

  return <AccountCtx.Provider value={value}>{children}</AccountCtx.Provider>;
}

export function useAccount(): AccountContextValue {
  const ctx = useContext(AccountCtx);
  if (!ctx) throw new Error("useAccount must be used inside AccountProvider");
  return ctx;
}
