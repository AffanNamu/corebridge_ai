import { LegalPage } from '@/components/LegalPage';

/** The ARO AI privacy policy (the URL app stores ask for). Public: no sign-in needed. */
export default function PrivacyPage() {
  return <LegalPage doc="aro-privacy" fallbackTitle="ARO AI privacy policy" />;
}
