import type { Metadata } from "next";
import Link from "next/link";
import { Contact, UPDATED } from "../shared";

export const metadata: Metadata = { title: "Terms · Flingi", description: "The terms for using Flingi." };

export default function TermsPage() {
  return (
    <>
      <h1>Terms</h1>
      <p className="text-[14px] text-ink/50">Last updated {UPDATED}</p>
      <p>
        These terms cover your use of Flingi, an internal feed your company provides to its employees. By signing in, you agree to them. Your
        company&apos;s agreement with us, if it has one, comes first where the two differ.
      </p>

      <h2>Using Flingi</h2>
      <ul>
        <li>Sign in only with your own work account, and only connect accounts that are yours.</li>
        <li>Use Flingi for your company&apos;s work. Don&apos;t use it to share anything you aren&apos;t allowed to share inside your company.</li>
        <li>Don&apos;t try to access other people&apos;s private sources, other companies&apos; data, or parts of the service you weren&apos;t given.</li>
      </ul>

      <h2>Your content</h2>
      <p>
        What you and your company put into Flingi stays yours. You let Flingi process it only to run the service for your company, as described in
        the <Link href="/privacy" className="font-medium text-indigo underline-offset-2 hover:underline">privacy policy</Link>.
      </p>

      <h2>Stories are drafts</h2>
      <p>
        Flingi writes stories with AI. They can be wrong or miss context, so check what goes out under your name before you approve it. You are
        responsible for what you choose to share.
      </p>

      <h2>Availability</h2>
      <p>
        Flingi is provided as is. We work to keep it running and accurate, but don&apos;t promise it will always be available or error-free, and
        aren&apos;t liable for indirect losses from using it, as far as the law allows.
      </p>

      <h2>Ending</h2>
      <p>
        You can stop using Flingi and disconnect your sources at any time. Your company can remove your access, and we can suspend access that breaks
        these terms.
      </p>

      <h2>Changes and questions</h2>
      <p>
        If these terms change in a way that matters, the date above changes. For questions, <Contact />.
      </p>
    </>
  );
}
