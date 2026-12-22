import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, type LegalSection } from "@/components/legal/legal-page";
import { LEGAL, orTbd } from "@/lib/config/legal";
import { RETENTION_COPY as R } from "@/lib/config/retention-copy";

export const metadata: Metadata = {
  title: "Terms of Service — UpdatePDF",
  description: "The terms for using UpdatePDF: accounts, credits, subscriptions, your content and acceptable use.",
};

const email = orTbd(LEGAL.contactEmail);

const sections: LegalSection[] = [
  {
    id: "agreement",
    title: "Agreement",
    body: (
      <p>
        These terms are an agreement between you and {orTbd(LEGAL.operator)} (&quot;we&quot;, &quot;us&quot;), which operates {LEGAL.serviceName}{" "}
        ({LEGAL.website}). By creating an account or using the service you accept them and our <Link href="/privacy">Privacy Policy</Link>. If you use{" "}
        {LEGAL.serviceName} for an organisation, you accept them on its behalf and confirm you are authorised to do so.
      </p>
    ),
  },
  {
    id: "accounts",
    title: "Accounts",
    body: (
      <ul>
        <li>You must be at least {LEGAL.minimumAge} years old.</li>
        <li>Give accurate information, keep your password secure and tell us at {email} if you suspect unauthorised access. You are responsible for activity on your account.</li>
        <li>One person per account, unless your plan includes additional seats.</li>
      </ul>
    ),
  },
  {
    id: "credits",
    title: "Credits",
    body: (
      <ul>
        <li>Tools use credits. The cost of each tool is shown before you run it, and current plan allowances are on the <Link href="/pricing">pricing page</Link>.</li>
        <li>Credits are deducted when a job starts. If the job fails or cannot be completed, the credits are returned automatically.</li>
        <li>A paid plan&apos;s monthly allowance is reset at each renewal; unused credits do not roll over.</li>
        <li>Credits have no cash value, cannot be transferred or sold, and are not refundable except where the law requires.</li>
      </ul>
    ),
  },
  {
    id: "subscriptions",
    title: "Subscriptions and payment",
    body: (
      <ul>
        <li>Paid plans are billed in advance each month through Stripe and <strong>renew automatically</strong> until cancelled.</li>
        <li>You can cancel at any time from the billing portal in Settings. Paid features continue until the end of the period you have paid for; then your account moves to the Free plan.</li>
        <li>Payments are non-refundable, including for partly used periods, except where the law requires otherwise.</li>
        <li><strong>Cancel your subscription before deleting your account.</strong> Account deletion is unavailable while a subscription can still renew.</li>
        <li>We may change prices or plan allowances. Changes to a paid plan apply from your next billing period, and we will tell you at least 30 days in advance.</li>
        <li>Prices exclude taxes unless stated; you are responsible for applicable taxes.</li>
      </ul>
    ),
  },
  {
    id: "your-content",
    title: "Your content",
    body: (
      <>
        <p>
          You keep all rights to the files, text and recordings you submit and to the results the tools produce for you (&quot;your content&quot;). You
          give us permission to store, process and transmit your content only as needed to provide the service to you, including through the service
          providers listed in our Privacy Policy. We do not use your content to train AI models.
        </p>
        <p>
          You confirm you have the right to submit your content and that processing it will not break any law or anyone else&apos;s rights. Files expire
          after {R.usableHours} hour and are deleted within {R.deletedWithinHours} hours, so <strong>download your results promptly and keep your own
          copies</strong>; we are not a storage or backup service.
        </p>
      </>
    ),
  },
  {
    id: "acceptable-use",
    title: "Acceptable use",
    body: (
      <>
        <p>You must not use {LEGAL.serviceName} to:</p>
        <ul>
          <li>create, alter or print cheques, invoices or other documents for fraud, forgery or deception, or for accounts you are not authorised to use;</li>
          <li>process content that is illegal, infringes others&apos; rights, or that you do not have permission to use;</li>
          <li>upload malware, or probe, overload or try to bypass the security, limits or credit system of the service;</li>
          <li>access other users&apos; data, or scrape, resell or copy the service without our written permission.</li>
        </ul>
        <p>We may suspend or remove access, and report activity to the authorities, if you break these rules.</p>
      </>
    ),
  },
  {
    id: "ai-and-output",
    title: "AI features and results",
    body: (
      <ul>
        <li>AI results (summaries, translations, chat answers, health scores, generated documents, and the Legal, HR and Finance agents) can be incomplete or wrong. Check them before relying on them.</li>
        <li>{LEGAL.serviceName} does not provide legal, financial, tax or other professional advice. Consult a qualified professional for decisions that matter.</li>
        <li>You are responsible for checking every document you produce before using it, including that printed cheques meet your bank&apos;s requirements.</li>
      </ul>
    ),
  },
  {
    id: "availability",
    title: "Availability and changes",
    body: (
      <p>
        We work to keep {LEGAL.serviceName} available but do not guarantee it will be uninterrupted or error-free. We may add, change or remove features.
        Some tools depend on third-party providers and may be unavailable when those providers are.
      </p>
    ),
  },
  {
    id: "termination",
    title: "Ending your use",
    body: (
      <p>
        You can stop using the service and delete your account at any time in <Link href="/settings">Settings</Link>. We may suspend or end your account
        if you seriously or repeatedly break these terms, if required by law, or if we discontinue the service. Where reasonable, we will give notice and
        refund prepaid fees for any period we can no longer provide.
      </p>
    ),
  },
  {
    id: "disclaimers",
    title: "Disclaimers",
    body: (
      <p>
        To the extent the law allows, the service is provided &quot;as is&quot; and &quot;as available&quot;, without warranties of any kind, including
        warranties of merchantability, fitness for a particular purpose and non-infringement. Nothing in these terms limits rights you have under consumer
        protection laws that cannot be excluded.
      </p>
    ),
  },
  {
    id: "liability",
    title: "Limitation of liability",
    body: (
      <p>
        To the extent the law allows, we are not liable for indirect, incidental, special or consequential losses, or for lost profits, revenue or data.
        Our total liability for any claim relating to the service is limited to the greater of the amount you paid us in the 12 months before the claim
        and US$50. These limits do not apply to liability that cannot be limited by law.
      </p>
    ),
  },
  {
    id: "indemnity",
    title: "Indemnity",
    body: (
      <p>
        If you use the service in breach of these terms or the law, or submit content you have no right to use, you agree to cover reasonable losses and
        costs we incur as a result, including claims by others.
      </p>
    ),
  },
  {
    id: "law",
    title: "Governing law and disputes",
    body: (
      <p>
        These terms are governed by the laws of {orTbd(LEGAL.governingLaw)}, and disputes will be resolved by its courts, unless the law of the country
        where you live as a consumer gives you the right to bring proceedings there. Please contact us first at {email}; most issues can be resolved
        informally.
      </p>
    ),
  },
  {
    id: "changes",
    title: "Changes to these terms",
    body: (
      <p>
        We may update these terms. We will post the new version here with a new effective date and, for material changes, notify you by email or in the
        app at least 30 days before they apply. Continuing to use the service after that means you accept the new terms.
      </p>
    ),
  },
  {
    id: "contact",
    title: "Contact",
    body: <p>{orTbd(LEGAL.operator)}, {orTbd(LEGAL.address)} · {email}</p>,
  },
];

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      intro={
        <p>
          Please read these terms carefully. They cover your account, how credits and subscriptions work, your rights to your content, and what you may
          not use {LEGAL.serviceName} for.
        </p>
      }
      sections={sections}
    />
  );
}
