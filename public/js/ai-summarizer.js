// AI Meeting Summary & Shared Conversation Log Renderer (Clean & Focused)
class AISummarizerUI {
  constructor() {
    this.currentReport = null;
  }

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  renderReport(report, containerElement) {
    this.currentReport = report;

    const topicsHtml = (report.mainTopics && report.mainTopics.length > 0)
      ? `<div class="report-topics-row">
           <span class="report-topics-label">Core Concepts:</span>
           ${report.mainTopics.map(t => `<span class="badge badge-blue">${this.escapeHtml(t)}</span>`).join('')}
         </div>`
      : '';

    const summaryParagraphs = (report.summaryText || 'No summary available.')
      .split('\n\n')
      .map(p => `<p style="margin-bottom: 8px;">${this.escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
      .join('');

    const logEntries = report.transcriptLog || [];
    const transcriptHtml = logEntries.length > 0
      ? logEntries.map(item => `
          <div class="report-log-row">
            <span class="report-log-time">[${this.escapeHtml(item.timeStr)}]</span>
            <span class="report-log-speaker">${this.escapeHtml(item.speaker)}:</span>
            <span class="report-log-text">${this.escapeHtml(item.text)}</span>
          </div>
        `).join('')
      : '<div class="channel-empty-note">No conversation entries were recorded in the shared transcript.</div>';

    const participantsText = (report.participantsList && report.participantsList.length > 0)
      ? report.participantsList.join(', ')
      : 'None';

    containerElement.innerHTML = `
      <div class="report-section">
        <h4>📋 MEETING SUMMARY & CORE CONCEPT</h4>
        <div class="report-exec-summary">
          ${topicsHtml}
          <div style="margin-top: 10px; line-height: 1.65;">
            ${summaryParagraphs}
          </div>
          <div style="margin-top: 12px; padding-top: 10px; border-top: 1px solid rgba(255,255,255,0.08); font-size: 0.78rem; color: #a5b4fc;">
            <strong>Participants:</strong> ${this.escapeHtml(participantsText)} &nbsp;|&nbsp;
            <strong>Total Entries:</strong> ${report.totalEntries || 0} &nbsp;|&nbsp;
            <strong>Total Words:</strong> ${report.totalWords || 0} &nbsp;|&nbsp;
            <strong>Date:</strong> ${this.escapeHtml(report.date || '')}
          </div>
        </div>
      </div>

      <div class="report-section">
        <h4>💬 SHARED CONVERSATION LOG</h4>
        <div class="report-transcript-log">
          ${transcriptHtml}
        </div>
      </div>
    `;
  }

  exportMarkdown(report) {
    if (!report) return;

    let md = `# ${report.title || 'Meeting Summary Report'}\n`;
    md += `**Date:** ${report.date || ''} | **Entries:** ${report.totalEntries || 0} | **Words:** ${report.totalWords || 0}\n`;
    if (report.participantsList && report.participantsList.length > 0) {
      md += `**Participants:** ${report.participantsList.join(', ')}\n`;
    }
    if (report.mainTopics && report.mainTopics.length > 0) {
      md += `**Core Concepts:** ${report.mainTopics.join(', ')}\n`;
    }
    md += `\n## Meeting Summary\n${report.summaryText || ''}\n\n`;

    md += `## Shared Conversation Log\n`;
    (report.transcriptLog || []).forEach(item => {
      md += `- **[${item.timeStr}] ${item.speaker}:** ${item.text}\n`;
    });

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `NetCord_Meeting_Summary_${Date.now()}.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
}

window.AISummarizerUI = AISummarizerUI;
