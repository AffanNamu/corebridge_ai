import { LegalPage } from '@/components/LegalPage';

/** The ARO AI terms of service. Public: no sign-in needed. */
export default function TermsPage() {
  return <LegalPage doc="aro-ai-terms" fallbackTitle="ARO AI terms of service" />;
}
