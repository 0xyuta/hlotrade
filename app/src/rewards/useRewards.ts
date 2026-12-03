import { DEFAULT_P_MIN_MICRO_USDC, splitClaim90_10, type Hash32 } from "@hlo/calc";
import { address } from "@solana/kit";
import { useCallback, useEffect, useState } from "react";
import { useConfig } from "../config/context";
import {
  fetchHloOnChainState,
  previewPendingStakingRewards,
  type HloOnChainState,
} from "../solana/hloProgram";
import { computeHloSpotPriceMicroUsdc, readRaydiumPoolReserves } from "../swap/client";
import { fetchLatestFile, fetchUserEntry, verifyUserProof, type LatestFile, type UserFileEntry } from "./files";

export interface YoursView {
  entitlement: bigint;
  claimed: bigint;
  grossClaimable: bigint;
  paid: bigint;
  refined: bigint;
  fees: bigint;
  mined: bigint;
  fromVault: bigint;
  refinedEarned: bigint;
  points: bigint;
  proof: Hash32[];
  proofMatchesChain: boolean;
  rootSynced: boolean;
  canClaim: boolean;
}

export interface RewardsSnapshot {
  chain: HloOnChainState;
  latest: LatestFile | null;
  userEntry: UserFileEntry | null;
  userFileRoot: Hash32 | null;
  yours: YoursView | null;
  pendingStakingRewards: bigint;
  spotPriceMicroUsdc: bigint;
  nowSec: bigint;
}

export type RewardsLoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: RewardsSnapshot };

export function computeYoursView(args: {
  user: string;
  chain: HloOnChainState;
  entry: UserFileEntry | null;
  fileRoot: Hash32 | null;
}): YoursView {
  const { user, chain, entry, fileRoot } = args;
  const entitlement = entry ? BigInt(entry.entitlement) : 0n;
  const claimed = chain.userClaimed;
  const grossClaimable = entitlement > claimed ? entitlement - claimed : 0n;
  const { paid, refined } = splitClaim90_10(grossClaimable);
  const cfg = chain.config;
  const rootSynced = Boolean(cfg && cfg.hasSettled && fileRoot && fileRoot === cfg.latestRoot);
  const proofMatchesChain = Boolean(cfg && cfg.hasSettled && entry && verifyUserProof(cfg.latestRoot, user, entry));
  const canClaim = Boolean(
    cfg && !cfg.paused && cfg.hasSettled && grossClaimable > 0n && proofMatchesChain && rootSynced,
  );
  return {
    entitlement,
    claimed,
    grossClaimable,
    paid,
    refined,
    fees: entry ? BigInt(entry.fees) : 0n,
    mined: entry ? BigInt(entry.mined) : 0n,
    fromVault: entry ? BigInt(entry.fromVault) : 0n,
    refinedEarned: entry ? BigInt(entry.refined) : 0n,
    points: entry ? BigInt(entry.points) : 0n,
    proof: entry?.proof ?? [],
    proofMatchesChain,
    rootSynced,
    canClaim,
  };
}

export function useRewards(user: string | null) {
  const cfg = useConfig();
  const [state, setState] = useState<RewardsLoadState>({ kind: "loading" });
  const [nowSec, setNowSec] = useState<bigint>(() => BigInt(Math.floor(Date.now() / 1000)));

  const load = useCallback(async () => {
    try {
      const [chain, latest, userRes, poolReserves] = await Promise.all([
        fetchHloOnChainState({
          rpcUrl: cfg.solanaRpc,
          programId: cfg.programId,
          hloMint: cfg.hloMint,
          usdcMint: cfg.usdcMint,
          user,
        }),
        fetchLatestFile(cfg.rewardsBase).catch(() => null),
        user ? fetchUserEntry(cfg.rewardsBase, user).catch(() => null) : Promise.resolve(null),
        cfg.raydiumPool
          ? readRaydiumPoolReserves(
              cfg.solanaRpc,
              cfg.raydiumPool,
              address(cfg.usdcMint),
              address(cfg.hloMint),
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      const sec = BigInt(Math.floor(Date.now() / 1000));
      const userEntry = userRes?.entry ?? null;
      const userFileRoot = userRes?.file.root ?? null;
      const yours = user ? computeYoursView({ user, chain, entry: userEntry, fileRoot: userFileRoot }) : null;
      const pendingStakingRewards = chain.config
        ? previewPendingStakingRewards(chain.config, chain.userStake, sec)
        : 0n;
      let spotPriceMicroUsdc = chain.config?.pMinMicroUsdc ?? DEFAULT_P_MIN_MICRO_USDC;
      if (poolReserves && poolReserves.inputReserve > 0n && poolReserves.outputReserve > 0n) {
        spotPriceMicroUsdc = computeHloSpotPriceMicroUsdc(poolReserves.inputReserve, poolReserves.outputReserve);
      } else if (latest?.spotPriceMicroUsdc) {
        spotPriceMicroUsdc = BigInt(latest.spotPriceMicroUsdc);
      }
      setNowSec(sec);
      setState({
        kind: "ready",
        data: {
          chain,
          latest,
          userEntry,
          userFileRoot,
          yours,
          pendingStakingRewards,
          spotPriceMicroUsdc,
          nowSec: sec,
        },
      });
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error ? e.message : "Could not load rewards." });
    }
  }, [cfg.solanaRpc, cfg.programId, cfg.hloMint, cfg.usdcMint, cfg.rewardsBase, cfg.raydiumPool, user]);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 30_000);
    return () => clearInterval(poll);
  }, [load]);

  // Smoothly update tail-drip staking reward preview every 10s without extra RPC calls
  useEffect(() => {
    const t = setInterval(() => {
      const sec = BigInt(Math.floor(Date.now() / 1000));
      setNowSec(sec);
      setState((prev) => {
        if (prev.kind !== "ready" || !prev.data.chain.config) return prev;
        return {
          kind: "ready",
          data: {
            ...prev.data,
            nowSec: sec,
            pendingStakingRewards: previewPendingStakingRewards(
              prev.data.chain.config,
              prev.data.chain.userStake,
              sec,
            ),
          },
        };
      });
    }, 10_000);
    return () => clearInterval(t);
  }, []);

  return { state, reload: load, nowSec };
}
