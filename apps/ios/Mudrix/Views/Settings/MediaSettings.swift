import SwiftUI

/// Media settings: how media is shown in the timeline, and what is done to photos and videos before they are uploaded
struct MediaSettings: View {
    @EnvironmentObject private var prefs: AppPreferences
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme

    /// Lengths of a typical phone clip (1080p, about 8 Mbit/s) used to show what the chosen settings do to it
    private static let exampleMinutes = [1, 5, 20]

    private static func sizeText(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }

    private static func megabytesText(_ megabytes: Int) -> String {
        sizeText(Int64(megabytes) * 1024 * 1024)
    }

    private var mediaVisibilityBinding: Binding<MediaVisibility> {
        Binding(
            get: { prefs.mediaVisibility },
            set: { next in
                prefs.mediaVisibility = next
                let client = session.client
                Task { try? await client?.setMediaPreviewConfig(mediaPreviews: next.rawValue, inviteAvatars: nil) }
            })
    }

    private var inviteAvatarsBinding: Binding<Bool> {
        Binding(
            get: { prefs.inviteAvatars },
            set: { next in
                prefs.inviteAvatars = next
                let client = session.client
                Task { try? await client?.setMediaPreviewConfig(mediaPreviews: nil, inviteAvatars: next) }
            })
    }

    var body: some View {
        SettingsPage(title: "settings.media.title") {
            SettingsSection(title: "settings.media.viewing") {
                PickerRow(label: "settings.privacy.mediaVisibility", selection: mediaVisibilityBinding,
                          options: [(.always, "settings.privacy.mediaVisibilityAlways"), (.private, "settings.privacy.mediaVisibilityPrivate"), (.never, "settings.privacy.mediaVisibilityNever")])
                ToggleRow(label: "settings.privacy.inviteAvatars", note: "settings.privacy.inviteAvatarsNote",
                          isOn: inviteAvatarsBinding)
            }
            linkEmbedsSections
            SettingsSection(title: "settings.media.photoUpload.title") {
                ToggleRow(label: "settings.media.photoUpload.strip", note: "settings.media.photoUpload.stripNote",
                          isOn: $prefs.photoStripMetadata)
                MenuPicker(selection: $prefs.photoUploadSize,
                           options: PhotoUploadSize.allCases.map { ($0, Text(verbatim: Self.photoSizeLabel($0))) }) {
                    VStack(alignment: .leading, spacing: WZ.Space.space1) {
                        Text("settings.media.photoUpload.size")
                            .font(.wizard(WZ.FontSize.lg))
                            .foregroundStyle(theme.textPrimary)
                        Text("settings.media.photoUpload.sizeNote")
                            .font(.wizard(WZ.FontSize.sm))
                            .foregroundStyle(theme.textMuted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            videoSection
        }
    }

    // MARK: Link embeds

    private var bulkMode: Binding<LinkEmbedMode?> {
        Binding(
            get: {
                let modes = Set(LinkEmbedService.allCases.map { prefs[keyPath: $0.modeKey] })
                return modes.count == 1 ? modes.first : nil
            },
            set: { mode in
                guard let mode else { return }
                for service in LinkEmbedService.allCases { prefs[keyPath: service.modeKey] = mode }
            })
    }

    @ViewBuilder
    private var linkEmbedsSections: some View {
        SettingsSection(title: "settings.media.linkEmbeds.title", note: "settings.media.linkEmbeds.note") {
            VStack(alignment: .leading, spacing: WZ.Space.space4) {
                Text("settings.media.linkEmbeds.bulk")
                    .font(.wizard(WZ.FontSize.lg))
                    .foregroundStyle(theme.textPrimary)
                LinkEmbedModePicker(title: "settings.media.linkEmbeds.bulk", selection: bulkMode, bulk: true)
            }
            .padding(.vertical, WZ.Space.space2)
        }
        SettingsSection(title: "settings.media.linkEmbeds.groupPlayers") {
            ForEach(LinkEmbedService.players) { service in
                LinkEmbedServiceRow(service: service)
            }
        }
        SettingsSection(title: "settings.media.linkEmbeds.groupCards") {
            Text("settings.media.linkEmbeds.via")
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textMuted)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(LinkEmbedService.cards) { service in
                LinkEmbedServiceRow(service: service)
            }
        }
    }
    private static func photoSizeLabel(_ size: PhotoUploadSize) -> String {
        switch size {
        case .original: return String(localized: "settings.media.photoUpload.sizeOriginal")
        case .px2560: return L10n.format("settings.media.photoUpload.sizeLarge", size.rawValue)
        case .px1920: return L10n.format("settings.media.photoUpload.sizeMedium", size.rawValue)
        case .px1280: return L10n.format("settings.media.photoUpload.sizeSmall", size.rawValue)
        }
    }

    @ViewBuilder
    private var videoSection: some View {
        SettingsSection(title: "settings.media.videoUpload.title") {
            PickerRow(label: "settings.media.videoUpload.mode", note: "settings.media.videoUpload.modeNote",
                      selection: $prefs.videoUploadMode,
                      options: [(.original, "settings.media.videoUpload.modeOriginal"), (.smart, "settings.media.videoUpload.modeSmart"), (.fixed, "settings.media.videoUpload.modeFixed")])
            if prefs.videoUploadMode != .original {
                MenuPicker(selection: $prefs.videoUploadMinSize,
                           options: VideoUploadMinSize.allCases.map { ($0, Text(verbatim: Self.megabytesText($0.megabytes))) }) {
                    Text("settings.media.videoUpload.minSize")
                        .font(.wizard(WZ.FontSize.lg))
                        .foregroundStyle(theme.textPrimary)
                }
                if prefs.videoUploadMode == .smart {
                    MenuPicker(selection: $prefs.videoUploadTarget,
                               options: VideoUploadTarget.allCases.map { ($0, Text(verbatim: targetLabel($0))) }) {
                        VStack(alignment: .leading, spacing: WZ.Space.space1) {
                            Text("settings.media.videoUpload.target")
                                .font(.wizard(WZ.FontSize.lg))
                                .foregroundStyle(theme.textPrimary)
                            Text("settings.media.videoUpload.targetNote")
                                .font(.wizard(WZ.FontSize.sm))
                                .foregroundStyle(theme.textMuted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                } else {
                    MenuPicker(selection: $prefs.videoUploadHeight,
                               options: VideoUploadHeight.allCases.map { ($0, Text(verbatim: "\($0.pixels)p")) }) {
                        Text("settings.media.videoUpload.height")
                            .font(.wizard(WZ.FontSize.lg))
                            .foregroundStyle(theme.textPrimary)
                    }
                }
                examples
            }
        }
    }

    private func targetLabel(_ target: VideoUploadTarget) -> String {
        if let megabytes = target.megabytes { return Self.megabytesText(megabytes) }
        return L10n.format("settings.media.videoUpload.targetServer", Self.sizeText(session.uploadLimit))
    }

    /// What the settings do to a 1080p phone clip of a few lengths
    private var examples: some View {
        let uploadPrefs = prefs.videoUploadPrefs()
        let target: CompressTarget = prefs.videoUploadMode == .fixed
            ? .fixed(height: uploadPrefs.height)
            : .smart(maxBytes: VideoPlan.smartMaxBytes(uploadPrefs, session.uploadLimit))
        return VStack(alignment: .leading, spacing: WZ.Space.space1) {
            Text("settings.media.videoUpload.examples")
                .font(.wizard(WZ.FontSize.lg))
                .foregroundStyle(theme.textPrimary)
            ForEach(Self.exampleMinutes, id: \.self) { minutes in
                Text(verbatim: Self.exampleLine(minutes: minutes, target: target))
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
            }
        }
    }

    private static func exampleLine(minutes: Int, target: CompressTarget) -> String {
        let durationSec = Double(minutes) * 60
        let original = Int64(durationSec * 8_000_000 / 8)
        let meta = VideoMeta(durationSec: durationSec, width: 1920, height: 1080, bitrate: 8_000_000)
        if let plan = VideoPlan.planCompression(meta, target) {
            return L10n.format("settings.media.videoUpload.exampleShrunk", "\(minutes)", sizeText(original),
                               "\(plan.height)", sizeText(min(Int64(plan.estimatedBytes), original)))
        }
        return L10n.format("settings.media.videoUpload.exampleSame", "\(minutes)", sizeText(original))
    }
}

/// Ask / Allow / Hide as a segmented control; at the largest text sizes, where segments would clip, a menu
private struct LinkEmbedModePicker: View {
    let title: LocalizedStringKey
    @Binding var selection: LinkEmbedMode?
    var bulk = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.theme) private var theme

    var body: some View {
        Picker(title, selection: $selection) {
            Text(LocalizedStringKey(bulk ? "settings.media.linkEmbeds.askAll" : "settings.media.linkEmbeds.ask")).tag(LinkEmbedMode?.some(.ask))
            Text(LocalizedStringKey(bulk ? "settings.media.linkEmbeds.allowAll" : "settings.media.linkEmbeds.on")).tag(LinkEmbedMode?.some(.on))
            Text(LocalizedStringKey(bulk ? "settings.media.linkEmbeds.hideAll" : "settings.media.linkEmbeds.off")).tag(LinkEmbedMode?.some(.off))
        }
        .labelsHidden()
        .modifier(LinkEmbedPickerStyle(compact: typeSize >= .xxLarge))
        .tint(theme.accent)
    }
}

private struct LinkEmbedPickerStyle: ViewModifier {
    let compact: Bool

    func body(content: Content) -> some View {
        if compact {
            content.pickerStyle(.menu).frame(maxWidth: .infinity, alignment: .leading)
        } else {
            content.pickerStyle(.segmented)
        }
    }
}

/// One service: its icon, name and what it covers, and its setting
private struct LinkEmbedServiceRow: View {
    let service: LinkEmbedService
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    private var mode: Binding<LinkEmbedMode?> {
        Binding(
            get: { prefs[keyPath: service.modeKey] },
            set: { if let mode = $0 { prefs[keyPath: service.modeKey] = mode } })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space4) {
            HStack(alignment: .top, spacing: WZ.Space.space5) {
                Image(service.icon)
                    .font(.system(size: WZ.SizeIcon.md))
                    .foregroundStyle(theme.textMuted)
                    .frame(width: WZ.SizeIcon.lg)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: WZ.Space.space1) {
                    Text(verbatim: service.name)
                        .font(.wizard(WZ.FontSize.lg))
                        .foregroundStyle(theme.textPrimary)
                    Text(LocalizedStringKey(service.descriptionKey))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            LinkEmbedModePicker(title: LocalizedStringKey(service.name), selection: mode)
        }
        .padding(.vertical, WZ.Space.space2)
    }
}