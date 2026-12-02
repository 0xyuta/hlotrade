import devRaw from "./dev.json";
import devnetRaw from "./devnet.json";
import mainnetRaw from "./mainnet.json";
import { validateConfig, type AppConfig, type Flavour } from "./validate";

const FLAVOUR: Flavour = typeof __HLO_FLAVOUR__ === "string" ? (__HLO_FLAVOUR__ as Flavour) : "solana";
const RAW = FLAVOUR === "dev" ? devRaw : FLAVOUR === "devnet" ? devnetRaw : mainnetRaw;
const result = validateConfig(RAW);

export const config: AppConfig | null = result.kind === "ok" ? result.config : null;
export const configProblem: string | null = result.kind === "invalid" ? result.reason : null;
