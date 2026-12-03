import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { config, configProblem } from "./config/load";
import { installVitePreloadErrorHandler } from "./ui/chunkReload";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { Loading } from "./ui/Loading";
import { NotDeployed } from "./ui/NotDeployed";
import { initTheme } from "./ui/theme";

initTheme();
installVitePreloadErrorHandler();

const App = lazy(() => import("./App").then((m) => ({ default: m.App })));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary network={config?.network ?? null}>
      {!config ? (
        <NotDeployed problem={configProblem} />
      ) : (
        <Suspense fallback={<Loading page />}>
          <App config={config} />
        </Suspense>
      )}
    </ErrorBoundary>
  </StrictMode>,
);
