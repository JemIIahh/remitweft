import { expect, it } from "vitest";
import { validStrength } from "./verdictStrength";

it("requires the verifier to confirm every part of a pinned live pass", () => {
  const trust = { source: "pinned", pinned: true, simulated: false, localChain: false } as const;
  expect(validStrength({ mode: "mainnet", trust })).toBe("pinned");
  expect(validStrength({ mode: "mainnet" })).toBe("unpinned");
  expect(validStrength({ mode: "mainnet", trust: { source: "pinned" } })).toBe("unpinned");
  expect(validStrength({ mode: "mainnet", trust: { ...trust, pinned: false } })).toBe("unpinned");
  expect(validStrength({ mode: "mainnet", trust: { ...trust, localChain: true } })).toBe("local");
  expect(validStrength({ mode: "mainnet", trust: { ...trust, simulated: true } })).toBe("simulated");
  expect(validStrength({ mode: "local-fixture", trust })).toBe("simulated");
  expect(validStrength({ mode: "mainnet", trust: { ...trust, source: "configured" } })).toBe("configured");
  expect(validStrength({ mode: "mainnet", trust: { ...trust, source: "user-supplied" } })).toBe("supplied");
});
