import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, type LegalSection } from "@/components/legal/legal-page";
import { LEGAL, orTbd } from "@/lib/config/legal";
import { RETENTION_COPY as R } from "@/lib/config/retention-copy";

export const metadata: Metadata = {
  title: "Privacy Policy — UpdatePDF",
  description: "What UpdatePDF collects, how long it is kept, who processes it and how to delete it.",
};

const email = orTbd(LEGAL.contactEmail);

/**
 * Every retention number comes from RETENTION_COPY, and the processor list must match
 * docs/PRIVACY_DATA_LIFECYCLE.md. tests/legal/legal-pages.test.ts checks both.
 */
const sections: LegalSection[] = [
  {
    id: "who-we-are",
    title: "Who we are",
    body: (
      <>
        <p>
          {LEGAL.serviceName} ({LEGAL.website}) is operated by {orTbd(LEGAL.operator)}, {orTbd(LEGAL.address)} (&quot;we&quot;, &quot;us&quot;).
          We are the controller of the personal information described here. Questions and requests: <strong>{email}</strong>.
        </p>
      </>
    ),
  },
  {
    id: "what-we-collect",
    title: "What we collect",
    body: (
      <>
        <ul>
          <li><strong>Account details:</strong> your email address, name (if you add one) and password. Passwords are stored only as a secure hash by our authentication provider.</li>
          <li><strong>Billing details:</strong> your plan, credit balance, credit history and a Stripe customer reference. Card details are entered on Stripe&apos;s page; we never see or store your card number.</li>
          <li><strong>Documents and recordings you submit:</strong> files you upload, files our tools produce, text extracted from them, your questions to AI features, and voice recordings for Voice → Document.</li>
          <li><strong>Things you save:</strong> invoices, cheque records (payee, amount, memo; not bank account numbers), templates, brand kits, signatures and Document Brain workspaces.</li>
          <li><strong>Usage and technical data:</strong> a record of each tool run (tool, time, status, credits; not document content), and short-lived server logs containing technical details such as IP address, time and error codes.</li>
        </ul>
        <p>We do not use advertising or analytics trackers, and we do not buy personal information from others.</p>
      </>
    ),
  },
  {
    id: "how-we-use",
    title: "How we use it",
    body: (
      <>
        <ul>
          <li><strong>To provide the service</strong> you ask for: processing documents, running AI features, saving your work (performance of our contract with you).</li>
          <li><strong>To bill you</strong> and keep an accurate credit history (contract; legal obligations for tax and accounting records).</li>
          <li><strong>To keep the service secure</strong> and working: preventing abuse, fixing errors, refunding failed jobs (our legitimate interests).</li>
          <li><strong>To contact you</strong> about your account, such as sign-in and password emails and important changes (contract; legitimate interests).</li>
        </ul>
        <p>
          <strong>Our team does not open your documents.</strong> They are processed automatically. We do not use your documents, extracted text or
          conversations to train AI models, and we do not sell your personal information or share it for advertising.
        </p>
      </>
    ),
  },
  {
    id: "retention",
    title: "How long we keep it",
    body: (
      <>
        <table>
          <thead><tr><th>Data</th><th>Kept for</th></tr></thead>
          <tbody>
            <tr><td>Uploaded files and tool results</td><td>Usable for {R.usableHours} hour, then refused and permanently deleted within {R.deletedWithinHours} hours</td></tr>
            <tr><td>Chat with PDF: the PDF</td><td>Deleted within {R.deletedWithinHours} hours</td></tr>
            <tr><td>Chat with PDF: extracted text and the conversation</td><td>{R.chatDays} days, then deleted</td></tr>
            <tr><td>Document Brain: the original PDF</td><td>{R.brainFileDays} days</td></tr>
            <tr><td>Document Brain: extracted text (search index) and conversations</td><td>Until you remove the document, delete the workspace or delete your account</td></tr>
            <tr><td>Voice recordings</td><td>Not stored by us (sent directly for transcription)</td></tr>
            <tr><td>Invoices, cheque records, templates, brand kits, signatures</td><td>Until you delete them or your account</td></tr>
            <tr><td>Account, credit history and billing records</td><td>While your account exists. Records we must keep by law (for example payment records held by Stripe) may be kept longer.</td></tr>
            <tr><td>Tool-run history</td><td>Kept for service integrity; separated from you (anonymised) when you delete your account</td></tr>
            <tr><td>Database backups</td><td>Deleted data can remain in encrypted backups for up to {R.backupDays} days until they are overwritten</td></tr>
          </tbody>
        </table>
      </>
    ),
  },
  {
    id: "processors",
    title: "Service providers who process your data",
    body: (
      <>
        <p>We share data only with providers that help us run the service, and only what each one needs:</p>
        <table>
          <thead><tr><th>Provider</th><th>What they receive</th><th>Why</th></tr></thead>
          <tbody>
            <tr><td>Supabase</td><td>Account data, saved work, files and extracted text</td><td>Database, file storage and sign-in</td></tr>
            <tr><td>Vercel</td><td>Requests passing through, server logs</td><td>Hosting the website and application</td></tr>
            <tr><td>Stripe</td><td>Email, plan and payment details</td><td>Payments and subscriptions</td></tr>
            <tr><td>PDF.co</td><td>The file being processed (and the password you choose for Protect PDF)</td><td>Compress, PDF → image, Edit, Fill form, OCR and Protect</td></tr>
            <tr><td>OpenAI</td><td>Document text, your questions and voice recordings</td><td>Summarize, Translate, Health Score, Chat with PDF, Document Brain and Voice → Document</td></tr>
          </tbody>
        </table>
        <p>
          Each provider handles data under its own terms and security commitments. We may also disclose information if the law requires it, to protect
          our users or the service, or as part of a merger or sale of the business (in which case this policy continues to apply).
        </p>
      </>
    ),
  },
  {
    id: "transfers",
    title: "International transfers",
    body: (
      <p>
        Our providers may process data in the United States and other countries. Where the law requires it, we rely on appropriate safeguards such as
        standard contractual clauses offered by those providers.
      </p>
    ),
  },
  {
    id: "security",
    title: "Security",
    body: (
      <ul>
        <li>All traffic is encrypted in transit (HTTPS), and our storage provider encrypts data at rest.</li>
        <li>Each account can only access its own data, enforced in the database itself.</li>
        <li>Downloads use short-lived private links that stop working when the file expires.</li>
        <li>No system is perfectly secure. If a breach affects your personal information, we will notify you and the authorities as the law requires.</li>
      </ul>
    ),
  },
  {
    id: "your-rights",
    title: "Your choices and rights",
    body: (
      <>
        <ul>
          <li><strong>Delete your account</strong> at any time in <Link href="/settings">Settings</Link>. This deletes your profile, saved work, chats, Brain workspaces and credit history; remaining stored files are permanently deleted within {R.deletedWithinHours} hours.</li>
          <li><strong>Delete individual items</strong> such as Brain documents, workspaces, invoices and templates from the app.</li>
          <li><strong>Access, correct, export or object:</strong> email {email}. We respond within 30 days, or sooner where the law requires.</li>
        </ul>
        <p>
          Depending on where you live (for example the EU/UK, California or India), you may have additional rights, including to withdraw consent and to
          complain to your data protection authority. We will not treat you differently for exercising them.
        </p>
      </>
    ),
  },
  {
    id: "cookies",
    title: "Cookies",
    body: (
      <p>
        We use only the cookies needed to keep you signed in. We do not use advertising or analytics cookies. Stripe sets its own cookies on its payment
        pages.
      </p>
    ),
  },
  {
    id: "children",
    title: "Children",
    body: (
      <p>
        {LEGAL.serviceName} is not intended for anyone under {LEGAL.minimumAge}, and we do not knowingly collect their data. If you believe a child has
        given us personal information, contact {email} and we will delete it.
      </p>
    ),
  },
  {
    id: "changes",
    title: "Changes to this policy",
    body: (
      <p>
        We will post any update here with a new effective date. For material changes, we will notify you by email or in the app before they take effect.
      </p>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      intro={
        <p>
          This policy explains what {LEGAL.serviceName} collects, how long it is kept, who processes it and how you can delete it. In short: files you
          upload expire after {R.usableHours} hour and are permanently deleted within {R.deletedWithinHours} hours, our team never opens your documents,
          and we never sell your data or use it to train AI.
        </p>
      }
      sections={sections}
    />
  );
}
