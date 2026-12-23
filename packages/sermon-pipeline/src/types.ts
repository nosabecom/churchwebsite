export type ServiceType =
  | "Sunday Service"
  | "Mid-week Service"
  | "Power Night"
  | "Special Service";

export type ContributorRole =
  | "Preacher"
  | "Co-Preacher"
  | "Worship Lead"
  | "Service Host"
  | "Opening / Closing Prayer"
  | "Announcements"
  | "Media / Production"
  | "Special Ministration";

export type TranscriptSource =
  | "gemini_youtube"
  | "gemini_audio"
  | "groq_whisper"
  | "deepgram"
  | "youtube_captions_fallback"
  | "manual";

export type ReviewStatus = "needs_review" | "needs_speaker" | "approved" | "ignored";

export type NotificationStatus = "pending" | "sent" | "failed" | "skipped";

export interface YouTubeVideoCandidate {
  youtubeId: string;
  url: string;
  title: string;
  description: string;
  publishedAt: string; // YYYY-MM-DD
  publishedTimestamp?: string; // Full ISO time from the RSS feed, when known.
  durationSeconds: number;
  liveStatus?: string;
  isShort?: boolean; // The RSS feed links this video under /shorts/.
}

export interface TimedCue {
  startSeconds: number;
  endSeconds: number;
  text: string;
  speakerCluster?: string;
}

export interface VoiceReferenceClip {
  youtubeId: string;
  startSeconds: number;
  endSeconds: number;
  note?: string;
}

export interface DirectoryPerson {
  _id: string;
  _rev?: string;
  name: string;
  honorific?: string;
  displayName: string;
  role?: string;
  ministryRoles: string[];
  isGuest: boolean;
  aliases: string[];
  learnedAliases: string[];
  speakingCues: string[];
  recentTopics: string[];
  enrolledSermonIds: string[];
  voiceReferenceClips: VoiceReferenceClip[];
  /** Biometric fields below are joined in memory from the private `voiceprint.<personId>` document. */
  voiceEmbedding?: number[];
  voiceSampleCount: number;
  voiceEmbeddingModel?: string;
  voiceEnrolledSermonIds?: string[];
  photoUrl?: string;
}

export interface DirectorySeries {
  _id: string;
  title: string;
  slug?: string;
  active: boolean;
}

export interface ContributorWindow {
  role: ContributorRole;
  startSeconds: number;
  endSeconds: number;
  textSnippet: string;
}

export interface ServiceSegmentation {
  serviceType: ServiceType;
  sermonStartSeconds: number;
  sermonEndSeconds: number;
  introStartSeconds: number;
  introEndSeconds: number;
  contributorWindows: ContributorWindow[];
  rationale: string;
}

export interface VoiceMatchScore {
  personId: string;
  displayName: string;
  similarity: number;
}

export type VisualSpeakerVerdict = "MATCHED" | "OTHER_SPEAKER" | "NON_SERMON" | "UNCLEAR";

export interface VisualSpeakerMatch {
  matchedPersonId?: string;
  matchedDisplayName?: string;
  verdict: VisualSpeakerVerdict;
  confidence: number;
  visualEvidence: string;
  checkedPersonIds: string[];
}

export interface AttributedContributor {
  personId: string;
  displayName: string;
  role: ContributorRole;
  timestampSeconds?: number;
  confidence: number;
  note?: string;
}

export interface SpeakerAttributionResult {
  speakerPersonId?: string;
  speakerDisplayName?: string;
  confidence: number;
  reviewStatus: ReviewStatus;
  attributionSummary: string;
  suggestedGuestSpeaker?: string;
  contributors: AttributedContributor[];
  warnings: string[];
}

export interface ExtractedScripture {
  reference: string;
  note: string;
  timestampSeconds?: number;
}

export interface ExtractedTranscriptSegment {
  startSeconds: number;
  timestamp: string;
  heading?: string;
  text: string;
}

export interface ExtractedSermonContent {
  title: string;
  seriesId?: string;
  suggestedSeries?: string;
  primaryScripture: string;
  summary: string;
  quote: string;
  keyScriptures: ExtractedScripture[];
  keyPoints: string[];
  transcriptSegments: ExtractedTranscriptSegment[];
  warnings: string[];
}

export interface PipelineDraftSummary {
  documentId: string;
  youtubeId: string;
  youtubeUrl: string;
  title: string;
  serviceType: ServiceType;
  publishedAt: string;
  sermonStartSeconds: number;
  duration: string;
  speakerDisplayName: string;
  speakerConfidence: number;
  reviewStatus: ReviewStatus;
  transcriptSource: TranscriptSource;
  quote: string;
  contributors: Array<{ displayName: string; role: ContributorRole }>;
  warnings: string[];
  studioUrl?: string;
  action:
    | "created_draft"
    | "updated_draft"
    | "skipped_existing"
    | "skipped_locked"
    | "skipped_ignored"
    | "skipped_ambiguous"
    | "dry_run";
}
