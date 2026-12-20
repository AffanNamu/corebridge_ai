// The user's profile for applications and their Applications list (platform stage 9). The profile keeps the server's
// own JSON shape (supabase/functions/_shared/profile/profile.ts checks it).

import { type Asset, callFn } from '@/lib/api';

export interface ProfileRow { [k: string]: string | undefined }

export interface ProfileData {
  name?: { full?: string; given?: string; family?: string };
  email?: string;
  phone?: string;
  location?: { city?: string; region?: string; country?: string; postcode?: string };
  headline?: string;
  links?: string[];
  education?: ProfileRow[];
  work?: ProfileRow[];
  skills?: string[];
  languages?: ProfileRow[];
  answers?: ProfileRow[];
  documents?: { asset_id: string; label: string }[];
}

export interface Profile { profile: ProfileData; version: number; updated_at: string | null }

export interface Application {
  id: string;
  job_id: string | null;
  asset_id: string | null;
  skill: string;
  title: string;
  organisation: string | null;
  url: string | null;
  opportunity: string;
  eligibility: string;
  status: string;
  reference: string | null;
  deadline: string | null;
  notes: string | null;
  created_at: string;
}

export const getProfile = () => callFn<Profile>('aro-jobs', 'profile_get');
/** Saves the whole profile; `version` is the one edited (an older one fails: "changed on another device"). */
export const saveProfile = (profile: ProfileData, version: number) => callFn<Profile>('aro-jobs', 'profile_save', { profile, version });
export const deleteProfile = () => callFn<{ deleted: boolean }>('aro-jobs', 'profile_delete');
export const listApplications = () => callFn<{ applications: Application[] }>('aro-jobs', 'application_list', { limit: 200 }).then((r) => r.applications ?? []);
export const updateApplication = (id: string, patch: Record<string, unknown>) => callFn('aro-jobs', 'application_update', { id, ...patch });
export const deleteApplication = (id: string) => callFn('aro-jobs', 'application_delete', { id });
export const libraryDocuments = () => callFn<{ assets: Asset[] }>('aro-assets', 'asset_list', { kind: 'document', limit: 100 }).then((r) => r.assets ?? []);

export const SKILL_LABEL: Record<string, string> = {
  'job-application': 'Job application',
  'funding-opportunity-application': 'Funding application',
  'online-registration': 'Registration',
  'appointment-booking': 'Booking',
};

export const STATUS_LABEL: Record<string, string> = {
  submitted: 'Sent, confirmed by the site',
  unknown: 'Sent? The site showed no confirmation',
  not_submitted: 'Not sent',
  failed: "Didn't finish",
  withdrawn: 'Withdrawn',
};

export const OPPORTUNITY_LABEL: Record<string, string> = {
  open: 'Open',
  upcoming: 'Not open yet',
  closed: 'Closed',
  uncertain: 'Not sure it is open',
};
