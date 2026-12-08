# Sign-in: email, Google, Apple, Microsoft, GitHub

ARO AI signs users in with Firebase Auth (project `corebridge-ai`), in the app (iOS and Android) and on the website.

| Method | iOS | Android | Web |
| --- | --- | --- | --- |
| Email and password | Form | Form | Form |
| Google | Browser sheet | Browser tab | Popup |
| Apple | **Native Sign in with Apple sheet** | Browser tab | Popup |
| Microsoft (personal, work and school accounts) | Browser sheet | Browser tab | Popup |
| GitHub | Browser sheet | Browser tab | Popup |

The browser sheet and tab show Firebase's sign-in page. No extra SDKs are in the app. The code is in:

- App: `apps/mobile/lib/data/remote/firebase/social_sign_in.dart`, with the buttons in `auth_screen.dart`.
- Web: `apps/web/src/lib/social.ts`, with the buttons in `app/login/page.tsx`.

A first sign-in creates the account, and the terms are accepted after sign-in as with email. Closing the sheet is not an
error. A method not yet switched on in Firebase says so ("GitHub sign-in is not switched on yet").

**One account per email.** Firebase keeps one account per email address (Authentication > Settings > User account
linking: "Link accounts that use the same email", the default). If someone signed up with email and password and then
taps Google with the same address, they are asked to log in the way they did before.

**Deleting an account** (Account > Delete my account): a social account confirms with its provider once more instead
of having to sign out and in again. An Apple account also has ARO's access revoked at Apple, as App Store Review
Guideline 5.1.1(v) requires.

## Switching each method on

All of this is done in the consoles. Client secrets go into the Firebase console only: never into the repository, GitHub
secrets or chat. The redirect (callback) URL used below is:

```
https://corebridge-ai.firebaseapp.com/__/auth/handler
```

### Google

1. Firebase console, then **Authentication > Sign-in method > Add new provider > Google**. Enable it and pick the
   support email.
2. **Android**: go to **Project settings > Your apps > Android app (com.corebridgetechs.coreai) > Add fingerprint** and
   add the **SHA-1** and **SHA-256** of the release key. The "Release Android" workflow prints them in its "Verify
   keystore" step. For an app installed from Google Play, also add the two fingerprints under Play Console > App
   integrity > App signing key.
3. **iOS**: switch Google on *before* downloading `GoogleService-Info.plist` (iOS setup, docs/IOS_TESTFLIGHT.md). The
   plist then has the `REVERSED_CLIENT_ID` the iOS build registers as the return URL. If the plist was downloaded
   earlier, download it again and update the `GOOGLESERVICE_INFO_PLIST_B64` secret.

### Apple

1. **App ID** (developer.apple.com, Identifiers, `com.corebridgetechs.coreai`): tick **Sign In with Apple**, then
   **Save**. Then edit the App Store provisioning profile, save it, download it again and update
   `IOS_PROVISION_PROFILE_B64`. The iOS workflow stops with a clear error if the profile lacks it.
2. Firebase console, then **Authentication > Sign-in method > Apple**. Enable it. This is all the native sign-in on
   iPhone needs.
3. For **Android and the website** (Apple's web sign-in), set up three things:
   - A **Services ID**: Identifiers, then **+**, then **Services IDs**.
     - Description: ARO AI sign-in.
     - Identifier: for example `com.corebridgetechs.coreai.signin`.
     - Tick Sign In with Apple, then Configure. Primary App ID: `com.corebridgetechs.coreai`.
     - Domains: `corebridge-ai.firebaseapp.com`.
     - Return URL: the redirect URL above.
   - A **key**: Keys, then **+**, tick Sign in with Apple, then Configure. Primary App ID:
     `com.corebridgetechs.coreai`. Download the `.p8` file; Apple lets you download it only once.
   - In Firebase's Apple provider, under "OAuth code flow configuration", enter:
     - the Services ID;
     - Team ID `3R8K9HU9HD`;
     - the key's Key ID;
     - the contents of that `.p8`.
4. Optional: under Apple's "Sign in with Apple for Email Communication", register the domain ARO sends email from, so
   people who hide their email still receive ARO's emails.

### Microsoft

1. Go to portal.azure.com, then **Microsoft Entra ID > App registrations > New registration**.
   - Name: ARO AI.
   - Supported account types: **Accounts in any organizational directory and personal Microsoft accounts**.
   - Redirect URI: platform **Web**, the redirect URL above.
2. **Certificates & secrets > New client secret**. Copy the secret's **Value** (shown once). Its expiry date is when
   Microsoft sign-in stops working, so set a reminder to renew it.
3. In Firebase, go to **Sign-in method > Microsoft**. Enable it and enter the **Application (client) ID** from the
   app's Overview page and the secret value.

### GitHub

1. Go to github.com, then **Settings > Developer settings > OAuth Apps > New OAuth App**. Use the account or
   organization that should own it.
   - Name: ARO AI.
   - Homepage URL: the ARO AI website.
   - Authorization callback URL: the redirect URL above.
2. Copy the **Client ID**, then **Generate a new client secret** and copy it.
3. In Firebase, go to **Sign-in method > GitHub**. Enable it and enter both.

This is separate from "Connect GitHub" in the Code Studio, which links repositories after the user has signed in.

### The website

In Firebase, go to **Authentication > Settings > Authorized domains** and add the website's domain (and `localhost` for
development) so the popups are allowed.

## Checking it

| Where | How |
| --- | --- |
| iPhone | A TestFlight build (docs/IOS_TESTFLIGHT.md). Sign in with each method, sign out, then delete a test account. With Apple, check the account disappears under Settings > Apple Account > Sign in with Apple |
| Android | A release build. Debug builds use the debug key, whose SHA fingerprints also need adding to Firebase for Google to work there |
| Web | The login page |

In the Firebase console, Authentication > Users shows each account and its provider.
