import { doc, getDoc, setDoc } from 'firebase/firestore';
import { firebase } from '@/lib/firebase';

export interface UserApiKeys {
  claude?: string;
  openai?: string;
  gemini?: string;
  qwen?: string;
  /** Keys kept on ARO's server (never sent back): provider → last four characters; '' means none. */
  serverKeys?: Record<string, string>;
}

const USERS_COLLECTION = 'users';

export async function getUserApiKeys(uid: string): Promise<UserApiKeys> {
  const snap = await getDoc(doc(firebase().db, USERS_COLLECTION, uid));
  if (!snap.exists()) return {};
  return (snap.data().apiKeys as UserApiKeys) ?? {};
}

export async function saveUserApiKeys(uid: string, apiKeys: UserApiKeys): Promise<void> {
  await setDoc(
    doc(firebase().db, USERS_COLLECTION, uid),
    { apiKeys, updatedAt: Date.now() },
    { merge: true },
  );
}
