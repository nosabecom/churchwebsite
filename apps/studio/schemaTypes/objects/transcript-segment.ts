import {ClockIcon} from '@sanity/icons/Clock'
import {defineField, defineType} from 'sanity'

export const transcriptSegment = defineType({
  name: 'transcriptSegment',
  title: 'Transcript segment',
  type: 'object',
  icon: ClockIcon,
  fields: [
    defineField({
      name: 'startSeconds',
      title: 'Start offset (seconds)',
      description: 'Offset in seconds from the beginning of the sermon.',
      type: 'number',
      validation: (rule) => rule.required().integer().min(0),
    }),
    defineField({
      name: 'timestamp',
      title: 'Timestamp label',
      description: 'Formatted MM:SS or H:MM:SS label shown above the paragraph.',
      type: 'string',
      validation: (rule) =>
        rule.required().regex(/^\d{1,2}:\d{2}(?::\d{2})?$/, {name: 'MM:SS or H:MM:SS'}),
    }),
    defineField({
      name: 'heading',
      title: 'Section heading',
      description: 'Optional short topic label for this portion of the sermon.',
      type: 'string',
      validation: (rule) => rule.max(100),
    }),
    defineField({
      name: 'text',
      title: 'Transcript text',
      type: 'text',
      rows: 5,
      validation: (rule) => rule.required(),
    }),
  ],
  preview: {
    select: {
      timestamp: 'timestamp',
      heading: 'heading',
      text: 'text',
    },
    prepare: ({timestamp, heading, text}) => ({
      title: [timestamp, heading].filter(Boolean).join(' · ') || 'Transcript segment',
      subtitle: typeof text === 'string' ? text.slice(0, 120) : undefined,
    }),
  },
})
