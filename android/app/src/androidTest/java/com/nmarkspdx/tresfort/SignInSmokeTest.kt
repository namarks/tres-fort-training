package com.nmarkspdx.tresfort

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import org.junit.Rule
import org.junit.Test

class SignInSmokeTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun freshInstallOffersGoogleSignInAfterRecreation() {
        compose.waitUntil(timeoutMillis = 20_000) {
            compose.onAllNodesWithTag("googleSignIn").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("googleSignIn").assertIsDisplayed()
        compose.activityRule.scenario.recreate()
        compose.onNodeWithText("Continue with Google").assertIsDisplayed()
        compose.onNodeWithText("Continue with Apple").assertDoesNotExist()
    }
}
