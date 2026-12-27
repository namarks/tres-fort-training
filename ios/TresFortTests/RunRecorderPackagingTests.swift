import XCTest
import HealthKit
import UIKit
@testable import TresFort

/// Runs in the beta smoke shard and both App Store shards.
@MainActor
final class RunRecorderPackagingTests: XCTestCase {
    func testRecorderPermissionsAndDeviceEligibility() {
        let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String]
        let location = Bundle.main.object(forInfoDictionaryKey: "NSLocationWhenInUseUsageDescription") as? String
        let bluetooth = Bundle.main.object(forInfoDictionaryKey: "NSBluetoothAlwaysUsageDescription") as? String
        let healthUpdate = Bundle.main.object(forInfoDictionaryKey: "NSHealthUpdateUsageDescription") as? String
        let motion = Bundle.main.object(forInfoDictionaryKey: "NSMotionUsageDescription") as? String
        XCTAssertEqual(modes, ["location", "audio", "bluetooth-central"])
        XCTAssertEqual(location?.contains("records your route"), true)
        XCTAssertEqual(bluetooth?.contains("heart rate monitor"), true)
        XCTAssertEqual(motion?.contains("barometer"), true)
        XCTAssertEqual(healthUpdate?.contains("saves runs you record"), true)
        XCTAssertTrue(CoreLocationRunSource.hasBackgroundLocationMode)
        if #available(iOS 26.0, *) {
            XCTAssertEqual(RunRecorderModel.isSupported,
                           HKHealthStore.isHealthDataAvailable() && UIDevice.current.userInterfaceIdiom == .phone)
        } else {
            XCTAssertFalse(RunRecorderModel.isSupported)
        }
        #if APP_STORE_BUILD
        XCTAssertNil(Bundle.main.object(forInfoDictionaryKey: "NSCalendarsFullAccessUsageDescription"))
        #endif
    }
}
