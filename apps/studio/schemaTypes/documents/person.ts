import {UserIcon} from '@sanity/icons/User'
import {defineArrayMember, defineField, defineType} from 'sanity'
import {sites} from '../shared/sites'

const honorificOptions = [
  {title: 'Pastor', value: 'Pastor'},
  {title: 'Minister', value: 'Minister'},
  {title: 'Evangelist', value: 'Evangelist'},
  {title: 'Deacon', value: 'Deacon'},
  {title: 'Deaconess', value: 'Deaconess'},
  {title: 'Brother', value: 'Brother'},
  {title: 'Sister', value: 'Sister'},
  {title: 'Guest', value: 'Guest'},
] as const

const ministryRoleTags = [
  {title: 'Preacher', value: 'preacher'},
  {title: 'Worship', value: 'worship'},
  {title: 'Service Host', value: 'host'},
  {title: 'Prayer', value: 'prayer'},
  {title: 'Announcements', value: 'announcements'},
  {title: 'Media / Production', value: 'media'},
] as const

export const person = defineType({
  name: 'person',
  title: 'Person / Speaker',
  type: 'document',
  icon: UserIcon,
  groups: [
    {name: 'profile', title: 'Public profile', default: true},
    {name: 'attribution', title: 'Speaker attribution'},
  ],
  fields: [
    defineField({
      name: 'honorific',
      title: 'Title / Honorific',
      description: 'Public ministry title displayed before the person’s name (e.g. Pastor, Minister).',
      type: 'string',
      group: 'profile',
      options: {
        list: honorificOptions.map(({title, value}) => ({title, value})),
      },
    }),
    defineField({
      name: 'name',
      title: 'Full name',
      description: 'Public display name only. Never store private Breeze ChMS member records here.',
      type: 'string',
      group: 'profile',
      validation: (rule) => rule.required().max(100),
    }),
    defineField({
      name: 'slug',
      title: 'Slug',
      type: 'slug',
      group: 'profile',
      options: {
        source: (doc) =>
          [doc.honorific, doc.name].filter((part) => typeof part === 'string' && part.trim()).join(' '),
        maxLength: 96,
      },
      validation: (rule) =>
        rule.required().custom((slug) => {
          if (!slug?.current) return true
          return (
            /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug.current) ||
            'Use lowercase letters, numbers, and single hyphens only.'
          )
        }),
    }),
    defineField({
      name: 'role',
      title: 'Public role',
      description: 'Shown on sermon cards and profiles (e.g. Senior Pastor, Assistant Pastor, Worship Lead).',
      type: 'string',
      group: 'profile',
      validation: (rule) => rule.max(100),
    }),
    defineField({
      name: 'ministryRoles',
      title: 'Service roles',
      description: 'Roles this person commonly serves in during livestreams.',
      type: 'array',
      group: 'profile',
      of: [{type: 'string'}],
      options: {
        list: ministryRoleTags.map(({title, value}) => ({title, value})),
      },
    }),
    defineField({
      name: 'isGuest',
      title: 'Guest speaker',
      description: 'Enable for visiting ministers who are not regular Cornerstone Assembly ministers.',
      type: 'boolean',
      group: 'profile',
      initialValue: false,
    }),
    defineField({
      name: 'sites',
      title: 'Visible on websites',
      description: 'Controls which websites rebuild when this public profile changes.',
      type: 'array',
      group: 'profile',
      initialValue: ['churchMain'],
      of: [{type: 'string'}],
      options: {
        list: sites.map(({title, value}) => ({title, value})),
      },
      validation: (rule) => rule.required().min(1),
    }),
    defineField({
      name: 'photo',
      title: 'Public portrait',
      type: 'editorialImage',
      group: 'profile',
    }),
    defineField({
      name: 'shortBio',
      title: 'Short public bio',
      type: 'text',
      rows: 3,
      group: 'profile',
      validation: (rule) => rule.max(300),
    }),
    defineField({
      name: 'aliases',
      title: 'Spoken & written aliases',
      description:
        'Alternate names used during service intros or YouTube titles (e.g. "Pst. Reuben", "Pastor Adeleye").',
      type: 'array',
      group: 'attribution',
      of: [{type: 'string'}],
    }),
    defineField({
      name: 'voiceReferenceClips',
      title: 'Voice reference clips (YouTube timestamps)',
      description:
        'Add 2–3 clean 25–45 second YouTube timestamps where only this person is speaking. Used by enroll-voices to build a non-PII speaker embedding.',
      type: 'array',
      group: 'attribution',
      of: [
        defineArrayMember({
          type: 'object',
          name: 'voiceReferenceClip',
          fields: [
            defineField({
              name: 'youtubeId',
              title: 'YouTube video ID',
              type: 'string',
              validation: (rule) =>
                rule.required().regex(/^[A-Za-z0-9_-]{11}$/, {name: '11-character YouTube ID'}),
            }),
            defineField({
              name: 'startSeconds',
              title: 'Start time (seconds)',
              type: 'number',
              validation: (rule) => rule.required().integer().min(0),
            }),
            defineField({
              name: 'endSeconds',
              title: 'End time (seconds)',
              type: 'number',
              validation: (rule) =>
                rule
                  .required()
                  .integer()
                  .min(5)
                  .custom((endSeconds, context) => {
                    const parent = context.parent as {startSeconds?: number} | undefined
                    if (typeof endSeconds !== 'number' || typeof parent?.startSeconds !== 'number') {
                      return true
                    }
                    const duration = endSeconds - parent.startSeconds
                    if (duration < 10) return 'Clip must be at least 10 seconds long.'
                    if (duration > 90) return 'Keep reference clips under 90 seconds.'
                    return true
                  }),
            }),
            defineField({
              name: 'note',
              title: 'Note',
              type: 'string',
            }),
          ],
          preview: {
            select: {
              youtubeId: 'youtubeId',
              startSeconds: 'startSeconds',
              endSeconds: 'endSeconds',
              note: 'note',
            },
            prepare: ({youtubeId, startSeconds, endSeconds, note}) => ({
              title: `${youtubeId ?? 'Video'} (${startSeconds ?? 0}s–${endSeconds ?? 0}s)`,
              subtitle: note,
            }),
          },
        }),
      ],
    }),
    defineField({
      name: 'voiceEmbedding',
      title: 'Voice embedding vector',
      description: 'Generated automatically from reference clips and confirmed published sermons. Do not edit manually.',
      type: 'array',
      group: 'attribution',
      of: [{type: 'number'}],
      readOnly: true,
      hidden: true,
    }),
    defineField({
      name: 'voiceSampleCount',
      title: 'Voice samples learned',
      description: 'Number of enrolled clips and confirmed sermons blended into this speaker’s voice profile.',
      type: 'number',
      group: 'attribution',
      initialValue: 0,
      readOnly: true,
    }),
    defineField({
      name: 'voiceEmbeddingModel',
      title: 'Voice embedding model',
      type: 'string',
      group: 'attribution',
      readOnly: true,
    }),
    defineField({
      name: 'voiceEnrolledAt',
      title: 'Voice enrolled at',
      type: 'datetime',
      group: 'attribution',
      readOnly: true,
    }),
    defineField({
      name: 'learnedAliases',
      title: 'Learned aliases (speaker memory)',
      description:
        'Alternate ways hosts have introduced this speaker in confirmed services. Automatically updated from published sermons.',
      type: 'array',
      group: 'attribution',
      of: [{type: 'string'}],
    }),
    defineField({
      name: 'speakingCues',
      title: 'Speaking cues & style memory',
      description:
        'Factual public speaking patterns learned from confirmed sermons (e.g., recurring greetings, preaching habits). Helps identify speakers even when audio matching is unavailable.',
      type: 'array',
      group: 'attribution',
      of: [{type: 'string'}],
    }),
    defineField({
      name: 'recentTopics',
      title: 'Recent preached topics (memory)',
      description: 'Recent confirmed sermon titles/themes for multi-part series continuity.',
      type: 'array',
      group: 'attribution',
      of: [{type: 'string'}],
      readOnly: true,
    }),
    defineField({
      name: 'enrolledSermonIds',
      title: 'Enrolled sermon YouTube IDs',
      type: 'array',
      group: 'attribution',
      of: [{type: 'string'}],
      readOnly: true,
      hidden: true,
    }),
    defineField({
      name: 'memoryUpdatedAt',
      title: 'Speaker memory updated at',
      type: 'datetime',
      group: 'attribution',
      readOnly: true,
    }),
  ],
  orderings: [
    {
      title: 'Name A–Z',
      name: 'nameAsc',
      by: [{field: 'name', direction: 'asc'}],
    },
  ],
  preview: {
    select: {
      honorific: 'honorific',
      name: 'name',
      role: 'role',
      isGuest: 'isGuest',
      media: 'photo',
    },
    prepare: ({honorific, name, role, isGuest, media}) => {
      const displayName = [honorific, name].filter(Boolean).join(' ')
      const details = [role, isGuest ? 'Guest' : undefined].filter(Boolean)
      return {
        title: displayName || 'Unnamed person',
        subtitle: details.join(' · ') || 'Cornerstone directory',
        media,
      }
    },
  },
})
