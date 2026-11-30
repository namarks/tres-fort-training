# Preparing a Google Play candidate

This is the draft release packet. The Play Console account, signing certificates, real-device checks, listing, declarations and distribution receipts belong to the release owner. Before creating any track release, check the **current Play Console requirements and the exact signed candidate**. The Android workstream records accepted tests and remaining gates.

## Build a candidate

1. Choose the reviewed revision and confirm that its Android checks, nightly emulator smoke and requested device checks passed. Configure Google sign-in on the API and register both the local testing certificate and the Play app-signing certificate with the Android OAuth client for `com.nmarkspdx.tresfort`. Put the Play signing certificate's SHA-256 fingerprint on the invite host when Android App Links ship.
2. Select an unused Play version code and a public version name. On the release machine, set these environment variables through the owner's secret manager:
   * `TF_VERSION_CODE`, `TF_VERSION_NAME`, `GOOGLE_WEB_CLIENT_ID` (the public OAuth web/server client ID).
   * `TF_UPLOAD_KEYSTORE` (an existing absolute path outside the checkout), `TF_UPLOAD_ALIAS`, `TF_STORE_PASSWORD`, `TF_KEY_PASSWORD` (the Play upload key).
3. Run `android/release/build-bundle.sh` with JDK 17 and the SDK from [the build guide](../README.md). It creates the release AAB, signs a copy with the upload key, verifies the archive signature against that alias and prints the signed bundle's SHA-256. It exits before building if required inputs are missing. Signing inputs stay outside Gradle. The output is local under `android/app/build/outputs/bundle/release/`.
4. Record the commit SHA, version code/name, signer SHA-256, AAB SHA-256 and tested devices in the private release evidence. Play signs installed APKs with the app-signing certificate, which may differ from the upload key. Test live Google sign-in and links using the Play-installed candidate.

## Store listing draft

**App name** — Très Fort

**Short description** — See your workouts and weekly training plan in one place.

**Full description** — Sign in with Google to view your Très Fort training plan. Open Today to see the workouts on your schedule, or browse the calendar to see what comes next.

Use the candidate's verified feature set to revise this text. Add offline lifting, Health Connect or run recording claims only after the corresponding device journeys have passed. Existing Apple members need to link Google to the same account on the web before first Android sign-in.

For Play Console, prepare a 512 × 512 store icon, a 1024 × 500 feature graphic and screenshots from the **release candidate** using a synthetic account. Use the established public brand artwork and look C. Supply the owner-confirmed support address, category, content rating, distribution countries, test-access instructions, advertising declaration and target audience. Never include a real member session or credentials in the listing.

## Privacy, health and data safety review

The table identifies candidate data flows and the evidence to check in the release build and deployed API. Permission to read a record is distinct from sending it off the phone. Record each enabled data type, collection purpose, whether it is optional, retention/deletion, service-provider handling and any user-directed sharing. Review SDK disclosures too.

| Area | What to verify against the signed candidate |
| --- | --- |
| Sign-in and account | Credential Manager obtains a Google ID token and the app sends it over HTTPS to the Worker to sign in. Review provider identifiers, email/name, account ID, invite redemption and account-management disclosures. A linked identity belongs to an existing account. |
| Plans, workouts and history | Identify which training plans, session dates, exercises, weights, durations, effort ratings and notes the member can send to the service. Review locally cached copies and queued writes alongside server retention. |
| Health Connect | Compare the merged manifest, actual permission requests and shipped import/export screens. Declare only records used by the candidate. For each exercise session, heart rate, power, cadence, distance, elevation, energy or weight type requested, explain the user-facing outcome, whether a copy leaves the device, retention and deletion. Document the direction of each transfer. Verify any route requires the member's consent. |
| Recorded runs and Bluetooth | Check the GPS track, activity times, elevation, planned steps and any strap heart rate. Trace uploads, optional copies, permissions, consent and whether a connected service receives a copy. Mark location as collected if a precise track leaves the phone. |
| Groups and coach | Trace which activity summaries a joined group or explicitly authorized AI coach can access. Verify sharing opt-ins and provider exclusions on the server. Do not classify all data as unshared based only on an opt-in switch. |
| Diagnostics | Check actual member usage metrics, app build/device info and user-submitted support reports, including attached logs or activities. Verify retention and any SDK/network metadata. |

The **public privacy policy** is `https://tresfort.app/privacy`. The candidate policy in `website/privacy.mjs` covers Google identity, Health Connect import and export, GPS/strap data, optional providers, group/coach visibility, local persistence and deletion. Before submitting, verify the signed candidate against those disclosures and confirm the public URL serves the reviewed revision. Compare the link from Health Connect's permission rationale with the one entered in Play Console. Check that members can initiate account deletion both in the app and from a publicly accessible web resource (the existing privacy page has a deletion-contact option). Verify actual behavior for a Google-only account and explain any documented retention exceptions in the form. Use the store account's actual registered developer identity and contact.

For the **Health apps** declaration choose the categories implemented in the candidate. Show the permission rationale and withdrawal path using real in-app screens. For a run recorder, compare release manifest foreground service types with the enabled functionality and Play's declaration form. Describe what starts recording, what the user sees while the screen is off, how to stop it, and the exact device connection if a connected-device service is used. Capture the requested demonstration video from a device. Include background location only if the actual release requests it.

## Track sequence

- The release owner first enrolls/verifies the developer account and configures Play App Signing. Review target SDK and current production access requirements. This project targets API 36.
- On owner approval of the exact build, use internal testing for sign-in, sync, offline recovery, Health Connect, GPS and Bluetooth as implemented. Record result and version; repair regressions before moving tracks.
- On separate approval, use closed testing. For a personal account created after November 13, 2023, Google currently requires at least 12 testers opted in continuously for 14 days before applying for production access. Check the account's actual eligibility in its dashboard and record feedback and changes.
- After testing, declarations and Play review, the owner decides whether to upload/roll out a production version and selects rollout countries and timing. A repository merge or successful local bundle build does not publish to any track.

Official references: [Android target API](https://support.google.com/googleplay/android-developer/answer/11926878), [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469), [Health Connect publishing](https://developer.android.com/health-and-fitness/health-connect/publish), [foreground service declarations](https://support.google.com/googleplay/android-developer/answer/13392821), [account deletion](https://support.google.com/googleplay/android-developer/answer/13327111), [testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465), [app signing](https://developer.android.com/studio/publish/app-signing).
