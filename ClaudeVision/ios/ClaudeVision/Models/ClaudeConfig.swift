import Foundation
import Security

struct ClaudeConfig: Codable {
    var gatewayHost: String = "your-mac.local"
    var gatewayPort: Int = 18790
    var videoFrameInterval: TimeInterval = 1.0
    var videoJPEGQuality: Double = 0.85
    var speechPauseThreshold: TimeInterval = 1.5
    var elevenLabsAPIKey: String = ""
    var elevenLabsVoiceId: String = "21m00Tcm4TlvDq8ikWAM" // Rachel (default)
    var channelToken: String = ""

    var baseURL: URL {
        URL(string: "http://\(gatewayHost):\(gatewayPort)")!
    }

    var wsURL: URL {
        var comps = URLComponents()
        comps.scheme = "ws"
        comps.host = gatewayHost
        comps.port = gatewayPort
        comps.path = "/ws"
        // Kept in the URL as well as the header: iOS may drop the Authorization
        // header on WebSocket upgrades. Both travel the same (LAN) connection.
        if !channelToken.isEmpty {
            comps.queryItems = [URLQueryItem(name: "token", value: channelToken)]
        }
        return comps.url!
    }

    var chatURL: URL { baseURL.appendingPathComponent("chat") }
    var healthURL: URL { baseURL.appendingPathComponent("health") }
    var toolsURL: URL { baseURL.appendingPathComponent("tools") }

    // MARK: - Persistence

    private static let storageKey = "ClaudeConfig"

    // Secrets (channel token, ElevenLabs key) are NOT in this list, so they are
    // never written to UserDefaults. They live in the iOS Keychain instead.
    private enum CodingKeys: String, CodingKey {
        case gatewayHost, gatewayPort, videoFrameInterval, videoJPEGQuality,
             speechPauseThreshold, elevenLabsVoiceId
    }

    func save() {
        if let data = try? JSONEncoder().encode(self) {
            UserDefaults.standard.set(data, forKey: Self.storageKey)
        }
        KeychainStore.set(channelToken, for: "channelToken")
        KeychainStore.set(elevenLabsAPIKey, for: "elevenLabsAPIKey")
    }

    static func load() -> ClaudeConfig {
        let data = UserDefaults.standard.data(forKey: storageKey)
        var config = data.flatMap { try? JSONDecoder().decode(ClaudeConfig.self, from: $0) } ?? ClaudeConfig()
        config.channelToken = KeychainStore.get("channelToken") ?? ""
        config.elevenLabsAPIKey = KeychainStore.get("elevenLabsAPIKey") ?? ""

        // One-time migration: older builds stored the secrets in UserDefaults.
        if let data,
           let legacy = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           legacy["channelToken"] != nil || legacy["elevenLabsAPIKey"] != nil {
            if config.channelToken.isEmpty, let t = legacy["channelToken"] as? String { config.channelToken = t }
            if config.elevenLabsAPIKey.isEmpty, let k = legacy["elevenLabsAPIKey"] as? String { config.elevenLabsAPIKey = k }
            config.save() // rewrites UserDefaults without the secrets
        }
        return config
    }
}

/// Minimal Keychain wrapper for the app's secrets (this device only, never synced).
enum KeychainStore {
    private static let service = "com.claudevision.app.secrets"

    static func set(_ value: String, for key: String) {
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
        SecItemDelete(base as CFDictionary)
        guard !value.isEmpty, let data = value.data(using: .utf8) else { return }
        var item = base
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }

    static func get(_ key: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
