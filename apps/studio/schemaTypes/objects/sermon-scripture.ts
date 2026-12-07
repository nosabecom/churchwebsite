import {BookIcon} from '@sanity/icons/Book'
import {defineField, defineType} from 'sanity'

export const sermonScripture = defineType({
  name: 'sermonScripture',
  title: 'Key scripture',
  type: 'object',
  icon: BookIcon,
  fields: [
    defineField({
      name: 'reference',
      title: 'Scripture reference',
      type: 'string',
      validation: (rule) => rule.required().max(80),
    }),
    defineField({
      name: 'note',
      title: 'Context note',
      description: 'Short explanation of how this passage was taught in the message.',
      type: 'string',
      validation: (rule) => rule.required().max(180),
    }),
    defineField({
      name: 'timestampSeconds',
      title: 'Timestamp (seconds)',
      description: 'Optional offset relative to the sermon start where this scripture is cited.',
      type: 'number',
      validation: (rule) => rule.integer().min(0),
    }),
  ],
  preview: {
    select: {
      title: 'reference',
      subtitle: 'note',
    },
  },
})
