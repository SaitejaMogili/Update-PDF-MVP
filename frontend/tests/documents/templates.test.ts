/**
 * Template rendering regression tests (BUG-004 and related). Synthetic data only.
 * Every template is rendered twice: typical values and "stress" values (long text,
 * several paragraphs, special characters, currency symbols). Set DOC_SAMPLES_DIR to
 * write the PDFs for visual inspection.
 */
import { describe, it, expect, vi } from "vitest";

// Never call OpenAI from tests: the AI step falls back to the user's own text on failure.
vi.mock("@/lib/openai", () => ({
  openai: { chat: { completions: { create: () => Promise.reject(new Error("AI disabled in tests")) } } },
}));

import { TEMPLATES, getTemplate } from "@/lib/templates/registry";
import { renderTemplate, type TemplateValues } from "@/lib/templates/renderer";
import { DocumentInputError } from "@/lib/pdf/engine";
import { inspectPdf, writeSample } from "./helpers";

const LOREM = "Our team delivers measurable outcomes through careful planning, transparent communication and weekly progress reviews with every stakeholder involved.";
const PARAS = `${LOREM}\n\nSecond paragraph after a blank line — with “quotes”, 50% & <symbols>, café, naïve, Ødegaard.\nThird line straight after a line break.`;
const LONG = Array.from({ length: 12 }, () => LOREM).join(" ");
const URL = "https://example.com/a/very/long/path/that/has/no/spaces/at/all/and/keeps/going/and/going/forever";

const TYPICAL: Record<string, TemplateValues> = {
  invoice: {
    invoiceNumber: "INV-001", invoiceDate: "2026-12-22", dueDate: "2027-01-21", fromName: "Northwind Studio",
    fromAddress: "42 Example Ave\nTestville", fromEmail: "billing@example.com", toName: "Contoso Ltd",
    toAddress: "7 Sample Rd\nDemo City", toEmail: "ap@example.org", currency: "INR", taxRate: 18,
    lineItems: [{ description: "Design work", quantity: 2, unitPrice: 15000 }, { description: "Hosting", quantity: 12, unitPrice: 499.5 }],
    notes: "Thank you.\nPay within 30 days.",
  },
  resume: {
    fullName: "Alex Example", email: "alex@example.com", phone: "+1 555 0100", location: "Austin, USA",
    linkedIn: "linkedin.com/in/alex-example", summary: "Product designer with 8 years of experience.\nLoves research.",
    experience: [
      { title: "Senior Designer", company: "Example Corp", duration: "2021 – Present", description: "Led the redesign of the checkout.\nMentored 4 designers." },
      { title: "Designer", company: "Sample Inc", duration: "2017 – 2021", description: "Built the design system." },
    ],
    education: [{ degree: "B.Des", institution: "Example University", year: "2017" }],
    skills: "Figma, research, prototyping, accessibility",
  },
  contract: {
    contractDate: "2026-12-22", clientName: "Contoso Ltd", clientAddress: "7 Sample Rd\nDemo City",
    providerName: "Northwind Studio", providerAddress: "42 Example Ave\nTestville",
    serviceDescription: "Website redesign.\n\nIncludes two revision rounds.", startDate: "2027-01-05", endDate: "2027-03-31",
    paymentAmount: "$5,000", paymentTerms: "Net 30", governingLaw: "Texas, USA", additionalTerms: "None.",
  },
  proposal: {
    proposalTitle: "Website Redesign Proposal", preparedBy: "Northwind Studio", preparedFor: "Contoso Ltd", proposalDate: "2026-12-22",
    executiveSummary: LOREM, problemStatement: "Slow site.\nLow conversion.", proposedSolution: LOREM,
    deliverables: "• New design\n• CMS setup\n• Training", timeline: "Week 1–2: discovery\nWeek 3–8: build", pricing: "€12,000 fixed", whyUs: LOREM,
  },
  "salary-slip": {
    companyName: "Example Pvt Ltd", companyAddress: "Plot 1, Example Road\nHyderabad 500001", employeeName: "Priya Example",
    employeeId: "EMP-042", designation: "Engineer", department: "Platform", payPeriod: "December 2026", payDate: "2026-12-31",
    currency: "INR",
    earnings: [{ description: "Basic Salary", amount: 85000 }, { description: "HRA", amount: 34000 }, { description: "Special Allowance", amount: 12500.5 }],
    deductions: [{ description: "Provident Fund", amount: 10200 }, { description: "Professional Tax", amount: 200 }, { description: "Income Tax (TDS)", amount: 14350 }],
    notes: "Computer-generated slip.",
  },
  "daily-planner": {
    plannerDate: "2026-12-22",
    topPriorities: [{ priority: "Ship invoice fix" }, { priority: "Review templates" }, { priority: "Plan tomorrow" }],
    schedule: [{ time: "9:00 AM", task: "Stand-up" }, { time: "10:00 AM", task: "Deep work" }, { time: "2:00 PM", task: "Review" }],
    notes: "Remember to print the cheque sample.\nCall the bank.", gratitude: "Tests are green.",
  },
  "content-calendar": {
    weekOf: "2026-12-21", brand: "UpdatePDF", goal: "Increase sign-ups by 20%",
    content: [
      { day: "Monday", platform: "LinkedIn", topic: "Launch post", format: "Post", status: "Planned" },
      { day: "Wednesday", platform: "Instagram", topic: "Cheque printing demo", format: "Reel", status: "In Progress" },
    ],
    notes: "Reuse the demo video.",
  },
  "business-plan": {
    businessName: "UpdatePDF", tagline: "Documents, done.", founderName: "Founder Example", industry: "SaaS",
    missionStatement: LOREM, problemSolution: PARAS, targetMarket: "Freelancers and small businesses.",
    competitiveAdvantage: "AI + templates.", revenueModel: "Subscriptions.\nCredit packs.",
    financialProjections: "Year 1: $120k\nYear 2: $480k", fundingNeeds: "$500,000 seed",
  },
  cheque: { payee: "Acme Supplies LLC", amountNumeric: "1250.75", date: "2026-12-22", memo: "Invoice 123", bankName: "Sample Bank", accountHolder: "Alex Example" },
  "job-description": {
    jobTitle: "Senior Frontend Engineer", companyName: "Example Corp", location: "Remote", employmentType: "Full-time",
    salaryRange: "$120,000 – $150,000", aboutCompany: LOREM, roleOverview: LOREM,
    responsibilities: "• Build features\n• Review code\n• Mentor", requirements: "• 5+ years React\n• TypeScript",
    niceToHave: "Next.js", benefits: "Health, 401k, remote budget", howToApply: "Email jobs@example.com",
  },
};

/** Long text, paragraphs, special characters and currency symbols in every text field. */
function stress(slug: string): TemplateValues {
  const base = { ...TYPICAL[slug] };
  const t = getTemplate(slug)!;
  for (const f of t.fields) {
    if (f.type === "textarea") base[f.key] = `${PARAS}\n\n${LONG}\n${URL}`;
    else if (f.type === "text" && !["amountNumeric", "routingNumber", "accountNumber", "paymentAmount"].includes(f.key)) {
      base[f.key] = `${String(base[f.key] ?? f.label)} — Ünïcødé & “Quotes” ₹€£$ ${slug === "cheque" ? "" : "with quite a lot of extra words to force wrapping in narrow places"}`.trim();
    }
    if (f.type === "array" && f.subFields) {
      const n = Math.min(f.maxItems ?? 6, 20);
      base[f.key] = Array.from({ length: n }, (_, i) => Object.fromEntries(f.subFields!.map((sf) => [
        sf.key,
        sf.type === "number" ? (sf.key === "quantity" ? i + 1 : 1234567.89 + i)
          : sf.type === "select" ? sf.options?.[i % sf.options.length]
          : sf.type === "textarea" ? PARAS
          : `${sf.label} ${i + 1}: ${LOREM.slice(0, 40 + (i * 13) % 80)}`,
      ])));
    }
  }
  return base;
}

describe("every template renders (typical values)", () => {
  it("covers all 10 templates", () => {
    expect(TEMPLATES.map((t) => t.slug).sort()).toEqual(Object.keys(TYPICAL).sort());
  });

  it.each(TEMPLATES.map((t) => t.slug))("%s", async (slug) => {
    const bytes = await renderTemplate(getTemplate(slug)!, TYPICAL[slug]);
    writeSample("templates", `${slug}-typical`, bytes);
    const r = await inspectPdf(bytes);
    expect(r.pages).toBeGreaterThanOrEqual(1);
    expect(r.text.length).toBeGreaterThan(50);
  });
});

describe("every template survives stress values (BUG-004: multi-line, long text, symbols)", () => {
  it.each(TEMPLATES.map((t) => t.slug).filter((s) => s !== "cheque"))("%s", async (slug) => {
    const values = stress(slug);
    const bytes = await renderTemplate(getTemplate(slug)!, values);
    writeSample("templates", `${slug}-stress`, bytes);
    const r = await inspectPdf(bytes);
    const flat = r.text.replace(/\s+/g, " ");
    // nothing silently dropped: the last word of the long URL and every paragraph survive
    if (getTemplate(slug)!.fields.some((f) => f.type === "textarea")) {
      expect(flat).toContain("Third line straight after a line break.");
      expect(r.text.replace(/\s+/g, "")).toContain("forever");
    }
    if (getTemplate(slug)!.fields.some((f) => f.type === "text")) expect(flat).toContain("Ünïcødé");
  });
});

describe("specific BUG-004 regressions", () => {
  it("Enter key (newline) in single-line fields no longer crashes", async () => {
    const values = { ...TYPICAL["daily-planner"], topPriorities: [{ priority: "Line one\nLine two" }], schedule: [{ time: "9:00\nAM", task: "Task\nwith break" }] };
    const r = await inspectPdf(await renderTemplate(getTemplate("daily-planner")!, values));
    expect(r.text).toContain("Line two");
    expect(r.text).toContain("with break");
  });

  it("content calendar topics are wrapped, not cut at 50 characters", async () => {
    const topic = "A very long caption that used to be cut after fifty characters and now wraps fully END";
    const values = { ...TYPICAL["content-calendar"], content: [{ day: "Monday", platform: "Blog", topic, format: "Article", status: "Planned" }] };
    const r = await inspectPdf(await renderTemplate(getTemplate("content-calendar")!, values));
    expect(r.text.replace(/\s+/g, " ")).toContain("wraps fully END");
  });

  it("salary slip: INR symbol, Indian grouping, totals and net pay", async () => {
    const r = await inspectPdf(await renderTemplate(getTemplate("salary-slip")!, TYPICAL["salary-slip"]));
    // earnings 85,000 + 34,000 + 12,500.50 = 1,31,500.50; deductions 24,750; net 1,06,750.50
    for (const s of ["₹1,31,500.50", "₹24,750.00", "₹1,06,750.50", "31/12/2026"]) expect(r.text).toContain(s);
  });

  it("salary slip: long company address is wrapped, not cut at 60 characters", async () => {
    const values = { ...TYPICAL["salary-slip"], companyAddress: "Unit 42, Seventh Floor, Some Very Long Business Park Road\nIndustrial Area Phase Two, Hyderabad 500032, Telangana, India END" };
    const r = await inspectPdf(await renderTemplate(getTemplate("salary-slip")!, values));
    expect(r.text).toContain("India END");
  });

  it("resume: long contact line is wrapped, not cut at 90 characters", async () => {
    const values = { ...TYPICAL.resume, linkedIn: "linkedin.com/in/a-really-long-profile-handle-that-goes-on-and-on-END" };
    const r = await inspectPdf(await renderTemplate(getTemplate("resume")!, values));
    expect(r.text.replace(/\s+/g, "")).toContain("on-and-on-END");
  });

  it("resume: a very long duration no longer squeezes the job title into one letter per line", async () => {
    const values = { ...TYPICAL.resume, experience: [{ title: "Senior Product Designer", company: "Example Corp", duration: "January 2019 – December 2024, part-time remote contract with quarterly renewals", description: "Did things." }] };
    const r = await inspectPdf(await renderTemplate(getTemplate("resume")!, values));
    expect(r.pages).toBe(1);
    expect(r.text).toContain("Senior Product Designer"); // title stays on one line
    expect(r.text.replace(/\s+/g, " ")).toContain("quarterly renewals");
  });

  it("a table cell taller than a page is rejected instead of drawn off the page", async () => {
    const values = { ...TYPICAL["content-calendar"], content: [{ day: "Monday", platform: "Blog", topic: "word ".repeat(3000), format: "Post", status: "Planned" }] };
    const err = await renderTemplate(getTemplate("content-calendar")!, values).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(DocumentInputError);
    expect(err.message).toMatch(/too long to fit on one page/);
  });

  it("long documents flow onto more pages with page numbers on every page", async () => {
    const values = { ...TYPICAL["job-description"], responsibilities: Array.from({ length: 80 }, (_, i) => `• Responsibility number ${i + 1}`).join("\n") };
    const r = await inspectPdf(await renderTemplate(getTemplate("job-description")!, values));
    expect(r.pages).toBeGreaterThan(1);
    expect(r.text).toContain("Responsibility number 80");
    r.pageTexts.forEach((t, i) => expect(t).toContain(`Page ${i + 1} of ${r.pages}`));
  });

  it.each(TEMPLATES.map((t) => t.slug).filter((s) => !["invoice", "cheque"].includes(s)))("%s renders with only required fields / empty optionals", async (slug) => {
    const t = getTemplate(slug)!;
    const values: TemplateValues = {};
    for (const f of t.fields) {
      if (!f.required) continue;
      values[f.key] = TYPICAL[slug][f.key];
    }
    const r = await inspectPdf(await renderTemplate(t, values));
    expect(r.pages).toBe(1);
  });
});

describe("template input errors are clear (route returns 400 + refund)", () => {
  it.each([
    ["Hindi text in a contract", "contract", { serviceDescription: "वेबसाइट डिज़ाइन" }, /Services Description contains characters that can't be printed yet/],
    ["Telugu name on a resume", "resume", { fullName: "రమేష్" }, /Full name contains characters/],
    ["non-numeric salary amount", "salary-slip", { earnings: [{ description: "Basic", amount: "ten thousand" }] }, /Earnings line 1 amount must be a number/],
    ["over 40 pages", "proposal", { executiveSummary: "Line\n".repeat(3000) }, /too long \(over 40 pages\)/],
    ["one field over 20,000 characters", "proposal", { executiveSummary: LONG.repeat(12) }, /Executive Summary is too long \(over 20,000 characters\)/],
  ])("%s", async (_n, slug, patch, msg) => {
    const err = await renderTemplate(getTemplate(slug)!, { ...TYPICAL[slug], ...patch }).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(DocumentInputError);
    expect(err.message).toMatch(msg);
  });
});
