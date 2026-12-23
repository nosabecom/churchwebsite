import {RobotIcon} from '@sanity/icons/Robot'
import {defineField, defineType} from 'sanity'

export const sermonAutomation = defineType({
  name: 'sermonAutomation',
  title: 'Automation & review metadata',
  type: 'object',
  icon: RobotIcon,
  options: {
    collapsible: true,
    collapsed: false,
  },
  fields: [
    defineField({
      name: 'reviewStatus',
      title: 'Review status',
      type: 'string',
      initialValue: 'needs_review',
      options: {
        layout: 'radio',
        list: [
          {title: 'Needs review', value: 'needs_review'},
          {title: 'Needs speaker confirmation', value: 'needs_speaker'},
          {title: 'Approved', value: 'approved'},
        ],
      },
    }),
    defineField({
      name: 'lockFromAutomation',
      title: 'Lock from automated updates',
      description:
        'Prevent scheduled or forced pipeline re-runs from overwriting manual edits on this sermon.',
      type: 'boolean',
      initialValue: false,
    }),
    defineField({
      name: 'transcriptSource',
      title: 'Transcript source',
      type: 'string',
      readOnly: true,
      options: {
        list: [
          {title: 'Gemini YouTube Native', value: 'gemini_youtube'},
          {title: 'Gemini Audio', value: 'gemini_audio'},
          {title: 'Groq Whisper', value: 'groq_whisper'},
          {title: 'Deepgram Nova', value: 'deepgram'},
          {title: 'YouTube captions fallback', value: 'youtube_captions_fallback'},
          {title: 'Manual entry', value: 'manual'},
        ],
      },
    }),
    defineField({
      name: 'youtubeVideoUrl',
      title: 'Source YouTube URL',
      type: 'url',
      readOnly: true,
    }),
    defineField({
      name: 'youtubeTitle',
      title: 'Original YouTube title',
      type: 'string',
      readOnly: true,
    }),
    defineField({
      name: 'speakerConfidence',
      title: 'Speaker attribution confidence',
      description: 'Combined score from 0 to 1 based on voice similarity, intro cues, and metadata.',
      type: 'number',
      readOnly: true,
      validation: (rule) => rule.min(0).max(1),
    }),
    defineField({
      name: 'attributionSummary',
      title: 'Attribution evidence',
      type: 'text',
      rows: 3,
      readOnly: true,
    }),
    defineField({
      name: 'suggestedGuestSpeaker',
      title: 'Detected guest speaker name',
      description:
        'Populated when the sermon intro or title mentions a speaker not yet in People & Speakers.',
      type: 'string',
      readOnly: true,
    }),
    defineField({
      name: 'suggestedSeries',
      title: 'Suggested series',
      type: 'string',
      readOnly: true,
    }),
    defineField({
      name: 'warnings',
      title: 'Pipeline warnings',
      type: 'array',
      of: [{type: 'string'}],
      readOnly: true,
    }),
    defineField({
      name: 'ingestedAt',
      title: 'Last ingested at',
      type: 'datetime',
      readOnly: true,
    }),
    defineField({
      name: 'pipelineVersion',
      title: 'Pipeline version',
      type: 'string',
      readOnly: true,
    }),
    defineField({
      name: 'detectedVoiceEmbedding',
      title: 'Detected primary speaker voice embedding',
      description:
        'Cached non-PII audio embedding from this sermon so publishing/confirming the speaker automatically teaches the speaker memory without re-downloading video.',
      type: 'array',
      of: [{type: 'number'}],
      readOnly: true,
      hidden: true,
    }),
    defineField({
      name: 'detectedVoiceModel',
      title: 'Detected voice embedding model',
      type: 'string',
      readOnly: true,
      hidden: true,
    }),
  ],
})
