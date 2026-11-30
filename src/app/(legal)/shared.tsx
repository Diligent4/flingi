/** Where questions go: LEGAL_CONTACT_EMAIL if set, otherwise the workspace administrator. */
export function Contact() {
  const email = process.env.LEGAL_CONTACT_EMAIL;
  return email ? (
    <>
      write to{" "}
      <a href={`mailto:${email}`} className="font-medium text-indigo underline-offset-2 hover:underline">
        {email}
      </a>
    </>
  ) : (
    <>ask your workspace administrator</>
  );
}

export const UPDATED = "November 22, 2026";
