import { Check, Copy } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { splitBlocks } from '../lib/blocks'
import { highlight } from '../lib/highlight'

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <button
      className="icon-button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => setCopied(false), 1500)
        })
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : label}
    </button>
  )
}

const CodeBlock = memo(function CodeBlock({ code, language }: { code: string; language: string }) {
  const html = useMemo(() => highlight(code, language), [code, language])
  return (
    <figure className="code">
      <figcaption><span>{language || 'text'}</span><CopyButton text={code} /></figcaption>
      <pre>{html === null ? <code>{code}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />}</pre>
    </figure>
  )
})

const components: Components = {
  // CodeBlock brings its own <pre>.
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const text = String(children ?? '')
    const language = /language-([\w+#-]+)/.exec(className ?? '')?.[1] ?? ''
    const isBlock = language !== '' || text.endsWith('\n')
    return isBlock ? <CodeBlock code={text.replace(/\n$/, '')} language={language} /> : <code>{text}</code>
  },
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
  // A remote image would leak that a chat was opened, so show its link instead.
  img: ({ src, alt }) => <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noreferrer">{alt || 'Image'}</a>,
  table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>
}

const plugins = [remarkGfm]

const Block = memo(function Block({ source }: { source: string }) {
  return <ReactMarkdown remarkPlugins={plugins} components={components}>{source}</ReactMarkdown>
})

export const Markdown = memo(function Markdown({ source }: { source: string }) {
  const blocks = useMemo(() => splitBlocks(source), [source])
  return <div className="markdown">{blocks.map((block, index) => <Block key={index} source={block} />)}</div>
})
