import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/shell/AppShell";
import { Skeleton } from "./components/ui";
import Landing from "./pages/Landing";

// The landing comes with the first load. Every page of the app comes when it is first opened.
const Demo = lazy(() => import("./pages/Demo"));
const Board = lazy(() => import("./pages/Board"));
const Ledger = lazy(() => import("./pages/Ledger"));
const Verify = lazy(() => import("./pages/Verify"));
const HowItWorks = lazy(() => import("./pages/HowItWorks"));
const Evidence = lazy(() => import("./pages/Evidence"));
const NotFound = lazy(() => import("./pages/NotFound"));

/** What holds a page's place while its code arrives: a headline and a row of cards. */
function PageLoading() {
  return (
    <div className="grid grid-cols-1 gap-8" aria-busy="true" aria-label="Loading the page">
      <div className="grid grid-cols-1 gap-4">
        <Skeleton className="h-12 w-[min(34rem,90%)]" />
        <Skeleton className="h-6 w-[min(26rem,70%)]" />
      </div>
      <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-56 rounded-3xl" />
        ))}
      </div>
    </div>
  );
}

const page = (element: React.ReactNode) => <Suspense fallback={<PageLoading />}>{element}</Suspense>;

export default function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, "")}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/app" element={<AppShell />}>
          <Route index element={<Navigate to="/app/demo" replace />} />
          <Route path="demo" element={page(<Demo />)} />
          <Route path="board" element={page(<Board />)} />
          <Route path="ledger" element={page(<Ledger />)} />
          <Route path="verify" element={page(<Verify />)} />
          <Route path="how-it-works" element={page(<HowItWorks />)} />
          <Route path="evidence" element={page(<Evidence />)} />
          <Route path="*" element={page(<NotFound />)} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
