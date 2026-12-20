'use client';

import { Shell } from '@/components/Shell';
import { ProfileView } from '@/components/ProfileEditor';
import { RequireAuth } from '@/lib/auth';
import {
  deleteApplication, deleteProfile, getProfile, libraryDocuments, listApplications, saveProfile, updateApplication,
} from '@/lib/profile';

const CALLS = {
  load: getProfile,
  save: saveProfile,
  remove: deleteProfile,
  applications: listApplications,
  updateApplication,
  deleteApplication,
  libraryDocuments,
};

export default function ProfilePage() {
  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-2xl p-6 sm:p-8">
          <h1 className="text-3xl font-bold text-text-primary">Your profile</h1>
          <p className="mt-1 text-sm text-text-secondary">The details ARO may use for job, funding and other applications, and what it applied for.</p>
          <ProfileView calls={CALLS} />
        </div>
      </Shell>
    </RequireAuth>
  );
}
