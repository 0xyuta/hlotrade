import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Instruction } from "@solana/kit";
import { useConfig } from "../config/context";
import {
  connectSolana,
  solanaSigner,
  watchSolanaWallets,
  type SolanaSigner,
  type SolanaWalletLike,
} from "./solana";
import { friendlySolanaError, sendSolanaInstructions, signSolanaV0Base64 } from "./tx";

export type Session =
  | { kind: "none" }
  | { kind: "wallet"; address: string; walletName: string; walletIcon: string; signer: SolanaSigner };

export interface SessionContextValue {
  session: Session;
  wallets: readonly SolanaWalletLike[];
  connecting: boolean;
  error: string | null;
  connect(wallet: SolanaWalletLike): Promise<void>;
  disconnect(): void;
  sendIxs(instructions: readonly Instruction[], opts?: { computeUnits?: number; priorityMicroLamports?: bigint }): Promise<string>;
  signV0Base64(instructions: readonly Instruction[]): Promise<string>;
}

const SessionCtx = createContext<SessionContextValue | null>(null);

function chainIdForCluster(cluster: "mainnet-beta" | "devnet" | "localnet"): string {
  if (cluster === "devnet") return "solana:devnet";
  if (cluster === "localnet") return "solana:localnet";
  return "solana:mainnet";
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const cfg = useConfig();
  const chain = chainIdForCluster(cfg.cluster);
  const [wallets, setWallets] = useState<SolanaWalletLike[]>([]);
  const [session, setSession] = useState<Session>({ kind: "none" });
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => watchSolanaWallets(chain, setWallets), [chain]);

  const connect = useCallback(
    async (wallet: SolanaWalletLike) => {
      setConnecting(true);
      setError(null);
      try {
        const account = await connectSolana(wallet, chain);
        const signer = solanaSigner(wallet, account, chain);
        setSession({
          kind: "wallet",
          address: account.address,
          walletName: wallet.name,
          walletIcon: wallet.icon,
          signer,
        });
      } catch (e) {
        setError(friendlySolanaError(e));
      } finally {
        setConnecting(false);
      }
    },
    [chain],
  );

  const disconnect = useCallback(() => {
    setSession({ kind: "none" });
    setError(null);
  }, []);

  const sendIxs = useCallback(
    async (instructions: readonly Instruction[], opts?: { computeUnits?: number; priorityMicroLamports?: bigint }) => {
      if (session.kind !== "wallet") throw new Error("Connect a Solana wallet first.");
      return sendSolanaInstructions({
        rpcUrl: cfg.solanaRpc,
        signer: session.signer,
        instructions,
        computeUnits: opts?.computeUnits,
        priorityMicroLamports: opts?.priorityMicroLamports,
      });
    },
    [cfg.solanaRpc, session],
  );

  const signV0Base64 = useCallback(
    async (instructions: readonly Instruction[]) => {
      if (session.kind !== "wallet") throw new Error("Connect a Solana wallet first.");
      return signSolanaV0Base64({
        rpcUrl: cfg.solanaRpc,
        signer: session.signer,
        instructions,
      });
    },
    [cfg.solanaRpc, session],
  );

  const value = useMemo<SessionContextValue>(
    () => ({ session, wallets, connecting, error, connect, disconnect, sendIxs, signV0Base64 }),
    [session, wallets, connecting, error, connect, disconnect, sendIxs, signV0Base64],
  );

  return <SessionCtx.Provider value={value}>{children}</SessionCtx.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionCtx);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}
