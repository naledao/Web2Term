import type { FeedbackAttachment } from '../../../shared/feedback'
import WorkspaceIcon from './WorkspaceIcon'
import './FeedbackAttachments.css'

export function feedbackFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function FeedbackAttachments({ files }: { files: FeedbackAttachment[] }) {
  if (!files.length) return null
  return <div className="feedback-links" aria-label="附件">
    {files.map((file, index) => <a key={index} href={file.url} target="_blank" rel="noopener noreferrer" title={file.name}>
      <WorkspaceIcon name="Paperclip" size={14} />
      <span>{file.name}</span><small>{feedbackFileSize(file.size)}</small>
    </a>)}
  </div>
}
