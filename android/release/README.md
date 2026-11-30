# Preparing a Google Play candidate

This is the draft release packet. The Play Console account, signing certificates, real-device checks, listing, declarations and distribution receipts belong to the release owner. Before creating any track release, check the **current Play Console requirements and the exact signed candidate**. The Android workstream records accepted tests and remaining gates.

## Build a candidate

1. Choose the reviewed revision and confirm that its Android checks, nightly emulator smoke and requested device checks passed. Configure Google sign-in on the API and register both the local testing certificate and the Play app-signing certificate with the Android OAuth client for `com.nmarkspdx.tresfort`. Set `ANDROID_CERT_SHA256` to the Play app-signing certificate’s SHA-256 fingerprint on the API Worker and in the [public website build](../../website/README.md#android-app-links) so invite and coach approval links both verify.
2. Select an unused Play version code and a public version name. On the release machine, set these environment variables through the owner's secret manager:
   * `TF_VERSION_CODE`, `TF_VERSION_NAME`, `GOOGLE_WEB_CLIENT_ID` (the public OAuth web/server client ID).
   * For an official release that enables Garmin Connect, set `TF_GARMIN_CONNECT_TILE` to the unchanged licensed 90 × 90 PNG from the owner’s private image set. The script validates the dimensions and supplies it to the release resource overlay only. Public debug builds use the neutral symbol. A release built without the tile keeps the Garmin connection disabled even if the server becomes eligible later. See the [official artwork procedure](../../docs/RELEASE-ASSETS.md).
   * `TF_UPLOAD_KEYSTORE` (an existing absolute path outside the checkout), `TF_UPLOAD_ALIAS`, `TF_STORE_PASSWORD`, `TF_KEY_PASSWORD` (the Play upload key).
3. Run `android/release/build-bundle.sh` with JDK 17 and the SDK from [the build guide](../README.md). It creates the release AAB, signs a copy with the upload key, verifies the archive signature against that alias and prints the SHA-256 fingerprints of the upload certificate and signed bundle. It exits before building if required inputs are missing. Signing inputs stay outside Gradle. The output is local under `android/app/build/outputs/bundle/release/`.
4. Record the commit SHA, version code/name, signer SHA-256, AAB SHA-256 and tested devices in the private release evidence. Play signs installed APKs with the app-signing certificate, which may differ from the upload key. Test live Google sign-in and links using the Play-installed candidate.

## Store listing draft

**App name** — Très Fort

**Short description** — See your workouts and weekly training plan in one place.

**Full description** — Sign in with Google to view your Très Fort training plan. Open Today to see the workouts on your schedule, or browse the calendar to see what comes next.

Use the candidate's verified feature set to revise this text. Add offline lifting, Health Connect or run recording claims only after the corresponding device journeys have passed. Existing Apple members need to link Google to the same account on the web before first Android sign-in.

The [Play icon](assets/play-icon.png) is a 512 × 512 RGBA PNG from the project’s full-bleed [fort artwork](../../docs/brand/app-icon.svg). The [feature graphic](assets/feature-graphic.png) is a 1024 × 500 RGB PNG using the project’s weekly training motif and bundled [Bebas Neue under the SIL Open Font License](../../website/public/assets/OFL-BebasNeue.txt). The original artwork and Très Fort brand retain their [project license and branding terms](../../LICENSE). The illustration uses synthetic training days. Regenerate them with Python 3 and Pillow (exports checked with 13.0.0):

```sh
python3 android/release/render-artwork.py
```

Running `android/check.sh emulator` also captures Today and Calendar from a **debug, offline API 35 emulator** seeded with a synthetic member. Gradle pulls `synthetic-today.png` and `synthetic-calendar.png` under `android/app/build/outputs/managed_device_android_test_additional_output/`. These are engineering review evidence. Take the Play screenshots of the exact **release candidate** with a synthetic account after verifying its layout. Supply the owner-confirmed support address, category, content rating, distribution countries, test-access instructions, advertising declaration and target audience. Never include a real member session or credentials in the listing.

## Privacy, health and data safety review

Draft Play Console responses for the current source candidate follow. Check the merged release manifest, credentials SDK disclosures, enabled API features and public policy before the owner enters the form. Play distinguishes collecting data from sharing it with a third party and has conditions for user-initiated transfers. Review each destination against the current form.

| Play data category | Proposed collection and purpose | Possible recipients or deletion controls |
| --- | --- | --- |
| Personal information | Google account identifier and email support authentication and account management. The app can send a provided name during sign-in. Training profile and display name support training and group features. | Cloudflare hosts the account. Joined groups can see the display name. Deleting the account removes the member’s account and training records, subject to the deletion-receipt exception in the policy. |
| Health and fitness | Training plans, sets, load, effort and optional workout history support training and progress. A member-initiated Health Connect import sends eligible workouts and available workout readings for the prior 30 days. Health Connect weight is a separate, in-memory, on-device view. | Eligible activity summaries can reach an explicitly authorized coach or opted-in group. Individual streams, swim details and tracks are visible only to the member. Reading permission can be revoked in Health Connect. Account deletion removes service copies. |
| Precise location | A member can record a run or explicitly add an imported Health Connect route. Saving a recording or importing a route sends its coordinates to the training service. Android draws the stored track locally. | A recording file including its route may be sent to linked Intervals.icu. Saving a run to Health Connect is a separate choice, with a separate option to include coordinates. Source and exported copies can be managed in their respective services. |
| Other user-generated content, files and photos | Entered notes, set feedback, activity descriptions, optional FIT imports, and support messages with an optional reply address or attached image support training and member assistance. | An authorized coach can see saved notes and feedback. The operator sees submitted support reports. Inspect provider-specific group and coach exclusions against candidate queries. |
| App activity and app information | The service records the client, app build, OS version, dates active and feature counts for member support and reliability. A support submission includes version/build and Android version. | Review the member-only/operator access boundaries and SDK disclosures. No advertising SDK is included in the current Android gradle dependencies. |

Draft **Health Connect permission purposes**, as implemented in `activity/HealthImport.kt`, `activity/HealthPanel.kt` and `recorder/RunHealthExport.kt`:

| Requested access | User-facing function |
| --- | --- |
| Read exercise | Import exercise sessions, activity title, timing, swim laps/segments and cycling cadence where present. Cycling pedaling cadence is covered by the exercise permission. The platform's per-session consent screen handles route import. |
| Read heart rate and power | Import measured series and summaries for charts and training load. |
| Read distance, elevation gained and total calories burned | Show the corresponding measured totals on the imported activity. |
| Read weight | Display the latest recent measurement on the device after a separate request. No weight value enters this import or account export. |
| Write exercise, distance and heart rate | Let the member save a finished recorded run to Health Connect. Write heart-rate samples only when the recording has them. |
| Write exercise route | Include the GPS path only when the member selects **Include GPS route** during export. |

The **public privacy policy** is `https://tresfort.app/privacy`. The candidate policy in `website/privacy.mjs` covers Google identity, Health Connect import and export, GPS/strap data, optional providers, group/coach visibility, local persistence and deletion. Before submitting, verify the signed candidate against those disclosures and confirm the public URL serves the reviewed revision. Compare the link from Health Connect's permission rationale with the one entered in Play Console. Check that members can initiate account deletion both in the app and from a publicly accessible web resource (the existing privacy page has a deletion-contact option). Verify actual behavior for a Google-only account and explain any documented retention exceptions in the form. Use the store account's actual registered developer identity and contact.

For the **Health apps** declaration choose the categories implemented in the candidate. Show the permission rationale and withdrawal path using real in-app screens. For a run recorder, compare release manifest foreground service types with the enabled functionality and Play's declaration form. Describe what starts recording, what the user sees while the screen is off, how to stop it, and the exact device connection if a connected-device service is used. Capture the requested demonstration video from a device. Include background location only if the actual release requests it.

## Track sequence

- The release owner first enrolls/verifies the developer account and configures Play App Signing. Review target SDK and current production access requirements. This project targets API 36.
- On owner approval of the exact build, use internal testing for sign-in, sync, offline recovery, Health Connect, GPS and Bluetooth as implemented. Record result and version; repair regressions before moving tracks.
- On separate approval, use closed testing. For a personal account created after November 13, 2023, Google currently requires at least 12 testers opted in continuously for 14 days before applying for production access. Check the account's actual eligibility in its dashboard and record feedback and changes.
- After testing, declarations and Play review, the owner decides whether to upload/roll out a production version and selects rollout countries and timing. A repository merge or successful local bundle build does not publish to any track.

Official references: [Play preview asset sizes](https://support.google.com/googleplay/android-developer/answer/9866151), [Android target API](https://support.google.com/googleplay/android-developer/answer/11926878), [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469), [Health Connect publishing](https://developer.android.com/health-and-fitness/health-connect/publish), [Android health permissions and consent](https://support.google.com/googleplay/android-developer/answer/12991134), [foreground service declarations](https://support.google.com/googleplay/android-developer/answer/13392821), [account deletion](https://support.google.com/googleplay/android-developer/answer/13327111), [testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465), [app signing](https://developer.android.com/studio/publish/app-signing).
