import {VideoIcon} from '@sanity/icons/Video'
import {defineField, defineType} from 'sanity'
import {isSlugUniqueWithinSite} from '../shared/site-slug-is-unique'
import {isYoutubeIdUniqueWithinSite} from '../shared/site-youtube-id-is-unique'
import {
  ownedBySameSiteFilter,
  personOnSameSiteFilter,
  siteOwnershipField,
  siteTitle,
} from '../shared/sites'

export const serviceTypeOptions = [
  {title: 'Sunday Service', value: 'Sunday Service'},
  {title: 'Mid-week Service', value: 'Mid-week Service'},
  {title: 'Power Night', value: 'Power Night'},
  {title: 'Special Service', value: 'Special Service'},
] as const

export const sermon = defineType({
  name: 'sermon',
  title: 'Sermon / Message',
  type: 'document',
  icon: VideoIcon,
  groups: [
    {name: 'content', title: 'Content', default: true},
    {name: 'attribution', title: 'Attribution'},
    {name: 'transcript', title: 'Transcript'},
    {name: 'seo', title: 'SEO'},
    {name: 'automation', title: 'Automation'},
  ],
  fields: [
    {...siteOwnershipField, group: 'content'},
    defineField({
      name: 'title',
      title: 'Title',
      type: 'string',
      group: 'content',
      validation: (rule) => rule.required().max(140),
    }),
    defineField({
      name: 'slug',
      title: 'Slug',
      type: 'slug',
      group: 'content',
      options: {
        source: 'title',
        maxLength: 96,
        isUnique: isSlugUniqueWithinSite,
      },
      validation: (rule) =>
        rule.required().custom((slug) => {
          if (!slug?.current) return true
          if (slug.current === 'archive') {
            return '"archive" is reserved for the /messages/archive page.'
          }
          return (
            /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug.current) ||
            'Use lowercase letters, numbers, and single hyphens only.'
          )
        }),
    }),
    defineField({
      name: 'publishedAt',
      title: 'Service date',
      type: 'date',
      group: 'content',
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'serviceType',
      title: 'Service type',
      type: 'string',
      group: 'content',
      initialValue: 'Sunday Service',
      options: {
        list: serviceTypeOptions.map(({title, value}) => ({title, value})),
      },
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'series',
      title: 'Sermon series',
      type: 'reference',
      group: 'content',
      to: [{type: 'sermonSeries'}],
      options: {filter: ownedBySameSiteFilter},
    }),
    defineField({
      name: 'youtubeId',
      title: 'YouTube video ID',
      description: '11-character ID from the YouTube watch URL (YouTube hosts the video; never upload raw video files to Sanity).',
      type: 'string',
      group: 'content',
      validation: (rule) =>
        rule
          .required()
          .regex(/^[A-Za-z0-9_-]{11}$/, {name: '11-character YouTube ID'})
          .custom(isYoutubeIdUniqueWithinSite),
    }),
    defineField({
      name: 'sermonStartSeconds',
      title: 'Sermon start time (seconds)',
      description: 'Offset in the YouTube livestream where the actual sermon begins so embedded playback jumps straight to the message.',
      type: 'number',
      group: 'content',
      initialValue: 0,
      validation: (rule) => rule.required().integer().min(0),
    }),
    defineField({
      name: 'sermonEndSeconds',
      title: 'Sermon end time (seconds)',
      description: 'Optional offset in the YouTube livestream where the sermon concludes.',
      type: 'number',
      group: 'content',
      validation: (rule) =>
        rule.integer().min(0).custom((endSeconds, context) => {
          const doc = context.document as {sermonStartSeconds?: number} | undefined
          if (typeof endSeconds !== 'number' || typeof doc?.sermonStartSeconds !== 'number') {
            return true
          }
          return endSeconds > doc.sermonStartSeconds || 'Sermon end time must be after start time.'
        }),
    }),
    defineField({
      name: 'duration',
      title: 'Sermon duration',
      description: 'Formatted duration of the sermon segment (MM:SS or H:MM:SS).',
      type: 'string',
      group: 'content',
      validation: (rule) =>
        rule.required().regex(/^\d{1,2}:\d{2}(?::\d{2})?$/, {name: 'MM:SS or H:MM:SS'}),
    }),
    defineField({
      name: 'primaryScripture',
      title: 'Primary scripture',
      type: 'string',
      group: 'content',
      validation: (rule) => rule.required().max(100),
    }),
    defineField({
      name: 'summary',
      title: 'Summary',
      description: '1–2 sentences strictly grounded in what was preached.',
      type: 'text',
      rows: 3,
      group: 'content',
      validation: (rule) => rule.required().max(320),
    }),
    defineField({
      name: 'quote',
      title: 'Pull quote',
      description: 'Verbatim quote spoken in the sermon.',
      type: 'text',
      rows: 3,
      group: 'content',
      validation: (rule) => rule.required().max(320),
    }),
    defineField({
      name: 'keyScriptures',
      title: 'Key scriptures',
      type: 'array',
      group: 'content',
      of: [{type: 'sermonScripture'}],
      validation: (rule) => rule.max(10),
    }),
    defineField({
      name: 'keyPoints',
      title: 'Key takeaways',
      type: 'array',
      group: 'content',
      of: [{type: 'string'}],
      validation: (rule) => rule.required().min(1).max(6),
    }),
    defineField({
      name: 'speaker',
      title: 'Primary preacher',
      description: 'Required before publishing. If an unrecognized guest preached, create a Person profile or select them here.',
      type: 'reference',
      group: 'attribution',
      to: [{type: 'person'}],
      options: {filter: personOnSameSiteFilter},
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'contributors',
      title: 'Service contributors',
      description: 'Other ministers and team members who served during the recording (worship lead, service host, prayer, announcements, media).',
      type: 'array',
      group: 'attribution',
      of: [{type: 'sermonContributor'}],
    }),
    defineField({
      name: 'transcriptSegments',
      title: 'Timestamped transcript',
      type: 'array',
      group: 'transcript',
      of: [{type: 'transcriptSegment'}],
      validation: (rule) => rule.required().min(1),
    }),
    defineField({
      name: 'seo',
      title: 'SEO',
      type: 'seo',
      group: 'seo',
    }),
    defineField({
      name: 'automation',
      title: 'Automation & review metadata',
      type: 'sermonAutomation',
      group: 'automation',
    }),
  ],
  orderings: [
    {
      title: 'Service date, newest first',
      name: 'publishedAtDesc',
      by: [{field: 'publishedAt', direction: 'desc'}],
    },
  ],
  preview: {
    select: {
      title: 'title',
      site: 'site',
      publishedAt: 'publishedAt',
      serviceType: 'serviceType',
      speakerHonorific: 'speaker.honorific',
      speakerName: 'speaker.name',
      reviewStatus: 'automation.reviewStatus',
      media: 'speaker.photo',
    },
    prepare: ({
      title,
      site,
      publishedAt,
      serviceType,
      speakerHonorific,
      speakerName,
      reviewStatus,
      media,
    }) => {
      const speakerLabel = [speakerHonorific, speakerName].filter(Boolean).join(' ') || 'Unassigned speaker'
      const statusBadge =
        reviewStatus === 'needs_speaker'
          ? 'Needs speaker'
          : reviewStatus === 'needs_review'
            ? 'Needs review'
            : reviewStatus === 'ignored'
              ? 'Ignored'
              : undefined
      const subtitle = [publishedAt, speakerLabel, serviceType, statusBadge, siteTitle(site)]
        .filter(Boolean)
        .join(' · ')

      return {
        title: title || 'Untitled sermon',
        subtitle,
        media,
      }
    },
  },
})
