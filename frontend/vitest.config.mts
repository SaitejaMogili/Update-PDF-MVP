import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

const config = {
  resolve: {
    alias: [
      { find: "server-only", replacement: r("./tests/stubs/server-only.ts") },
      { find: /^@\//, replacement: r("./src/") + "/" },
    ],
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 60_000,
    // Synthetic values only — no real keys. Price IDs let the code map prices to plans.
    env: {
      STRIPE_PRO_PRICE_ID: "price_test_pro",
      STRIPE_BUSINESS_PRICE_ID: "price_test_business",
      STRIPE_WEBHOOK_SECRET: "whsec_test_synthetic",
      STRIPE_SECRET_KEY: "sk_test_synthetic_not_a_real_key",
    },
  },
};

export default config;
