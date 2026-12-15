# ARO AI on TestFlight

`.github/workflows/release-ios.yml` builds the app in `apps/mobile` as a signed App Store IPA on a macOS 26 runner and
uploads it to App Store Connect, where it shows up in TestFlight. It works like EleagueHub3's `ios.yml`: manual signing
with the Apple Distribution certificate and an App Store provisioning profile, then `xcrun altool` with an App Store
Connect API key.

One difference: the Xcode project is committed in `apps/mobile/ios`, so it is not regenerated and patched on every run.
The fixes EleagueHub3 needed are already in the project:

- The Firebase plist and the privacy manifest are wired into the Runner target. The workflow writes the plist from a
  secret and checks both are inside the IPA.
- iOS 15 is the minimum version.
- Swift Package Manager is off, so CocoaPods handles every plugin.
- The camera, photo, microphone and speech usage texts are set.
- Export compliance is answered (`ITSAppUsesNonExemptEncryption = false`).
- The app icon has no alpha channel, as App Store icons must not.

| | |
| --- | --- |
| App name on the phone | ARO AI |
| Bundle ID | `com.corebridgetechs.coreai` (the same as Android) |
| Version | The `version_name` input (1.0.0 by default). On a push it is the repository variable `IOS_VERSION_NAME`, else 1.0.0 |
| Build number | The workflow's run number, which only goes up |
| Runs | By hand (Actions, Release iOS (TestFlight), Run workflow), and on a push to `master` that changes the app |

Until the secrets below are set, a push only runs a short Linux check that says which secrets are missing. It does not
spend macOS minutes or fail.

## Signing without a Mac (the default)

When the App Store Connect API key secrets (`ASC_API_KEY_ID`, `ASC_API_ISSUER_ID`, `ASC_API_KEY_P8_B64`) are set, the
workflow makes its own signing on GitHub's Mac each run (`.github/scripts/asc_signing.py`):

1. a new private key and an Apple Distribution certificate for it, through the App Store Connect API;
2. an App Store provisioning profile for `com.corebridgetechs.coreai` with that certificate (it carries the App ID's
   capabilities, Sign in with Apple included);
3. after the build and upload, even when the run fails, the profile is deleted and the certificate revoked. Builds
   already uploaded are re-signed by Apple, so TestFlight and the App Store are not affected.

No `.p12`, password or profile secret is needed in this mode, and no private key is kept anywhere. Apple emails the
account when a certificate is made and revoked. The API key needs the **Admin** role (App Store Connect, Users and
Access, Integrations), and the account must have room for one more Apple Distribution certificate while a run is going
(revoke unused ones in Certificates if Apple says the limit is reached).

Without the API key, the `.p12` and profile secrets below are used instead.

## One-time setup

### 1. Apple Developer (developer.apple.com, Certificates, IDs & Profiles)

1. Go to **Identifiers**, then **+**, then **App IDs**, then **App**.
   - Description: ARO AI.
   - Bundle ID: Explicit, `com.corebridgetechs.coreai`.
   - Capabilities: tick only **Sign In with Apple**. The app has a Sign in with Apple button (docs/SIGN_IN.md), and
     the workflow checks the profile allows it.
2. Go to **Profiles**, then **+**, then **Distribution: App Store Connect**.
   - Pick the `com.corebridgetechs.coreai` App ID.
   - Pick the same **Apple Distribution** certificate EleagueHub3 uses.
   - Name it, for example `ARO AI App Store`. That exact name is the `IOS_PROVISION_PROFILE_NAME` secret.
   - Download the `.mobileprovision` file.

### 2. App Store Connect (appstoreconnect.apple.com)

1. Go to **Apps**, then **+**, then **New App**.
   - Platform: iOS.
   - Name: ARO AI. App Store names are unique, so if it is taken, use something like "ARO AI Assistant".
   - Bundle ID: `com.corebridgetechs.coreai`.
   - SKU: any value, for example `aro-ai-ios`.
2. The API key EleagueHub3 already uses (Users and Access, Integrations, App Store Connect API) also works for this app.
   It belongs to the team, not to one app.

### 3. Firebase (console.firebase.google.com, project `corebridge-ai`)

Switch on Google sign-in (Authentication > Sign-in method) first, so the plist includes the IDs Google sign-in needs
on iPhone (docs/SIGN_IN.md).

1. Go to **Project settings**, then **Add app**, then **iOS**.
   - Bundle ID: `com.corebridgetechs.coreai`.
   - App nickname: ARO AI iOS.
2. Download `GoogleService-Info.plist`. You don't need to add the SDK or change code: the app already calls
   `Firebase.initializeApp()`.

### 4. GitHub secrets (AffanNamu/corebridge_ai, Settings, Secrets and variables, Actions)

To make a base64 value on a Mac, run `base64 -i FILE | pbcopy`. On Windows PowerShell, run
`[Convert]::ToBase64String([IO.File]::ReadAllBytes("FILE")) | Set-Clipboard`.

| Secret | Value | Same as EleagueHub3? |
| --- | --- | --- |
| `IOS_DIST_CERT_P12_B64` | base64 of the Apple Distribution `.p12` | Yes, same file |
| `IOS_DIST_CERT_PASSWORD` | the `.p12` password | Yes |
| `IOS_EXPORT_TEAM_ID` | the 10-character Apple Team ID | Yes |
| `ASC_API_KEY_ID` | the App Store Connect API Key ID | Yes |
| `ASC_API_ISSUER_ID` | the Issuer ID | Yes |
| `ASC_API_KEY_P8_B64` | base64 of the `AuthKey_XXXX.p8` file | Yes, same file |
| `KEYCHAIN_PASSWORD` | any random text (optional) | Any |
| `IOS_PROVISION_PROFILE_B64` | base64 of the new `.mobileprovision` from step 1 | **No, new** |
| `IOS_PROVISION_PROFILE_NAME` | the profile's exact name, for example `ARO AI App Store` | **No, new** |
| `GOOGLESERVICE_INFO_PLIST_B64` | base64 of the `GoogleService-Info.plist` from step 3 | **No, new** |

GitHub never shows a secret's value again, even to its owner. To reuse the EleagueHub3 values, base64 the original
`.p12` and `.p8` files again. Apple allows the `.p8` to be downloaded only once, so keep it safe; if it is lost, make a
new API key and update both repositories. The `SUPABASE_*` and `CLOUDINARY_CLOUD_NAME` secrets are already in the
repository for the Android release.

### 5. Run it

Go to **Actions**, then **Release iOS (TestFlight)**, then **Run workflow**. The run takes about 20-30 minutes. After
the upload, Apple processes the build for 5-30 minutes. It then appears under **App Store Connect, ARO AI, TestFlight**:

- Add yourself under **Internal Testing**. That needs no review, and testers install it with the TestFlight app.
- **External testers** need one short Beta App Review of the first build.

## When a run fails

The workflow prints what it checks, never secret values. Most failures name the cause:

| Message | Fix |
| --- | --- |
| "these repository secrets are not set yet" | Add the secrets it lists |
| "The provisioning profile is for X, not com.corebridgetechs.coreai" | Make the profile for the right App ID (step 1) |
| "GoogleService-Info.plist is for X" | Download the plist of the iOS app registered with `com.corebridgetechs.coreai` |
| "No valid code signing certificates" | The `.p12` or its password is wrong, or the certificate expired or was revoked |
| "The API key may not create a distribution certificate" | Give the API key the Admin role, or make a new Admin key and update the three `ASC_API_*` secrets |
| "Apple refused a new distribution certificate" | The account has as many Apple Distribution certificates as it allows: revoke an unused one, then run again |
| "IOS_DIST_CERT_PASSWORD does not open IOS_DIST_CERT_P12_B64" | The password secret is not the one typed when exporting the `.p12` (leave it empty only if the export password was blank). A `.p12` made with OpenSSL 3 is re-wrapped for macOS automatically |
| "The .p12 holds the certificate without its private key" | Export again from Keychain Access with the certificate and its key selected together |
| altool "Failure to authenticate" (-26000) | Check the API key ID and issuer (the lengths are printed) and re-encode the `.p8` |
| "bundle version must be higher" | A build with this number was already uploaded. Run again for a higher run number |
| "must be built with the iOS 26 SDK" | The runner's Xcode is too old. Keep `runs-on: macos-26` |
