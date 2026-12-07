'use client';

import { useEffect, useState } from 'react';

interface TextLine {
  content: string;
  type: 'command' | 'success' | 'output';
  isVisible: boolean;
  isTyping: boolean;
  displayText: string;
}

export default function TerminalDemo() {
  const [lines, setLines] = useState<TextLine[]>([]);
  const [cursorVisible, setCursorVisible] = useState(true);

  const sequences = [
    // Deployment & Security
    [
      { content: '$ symplax connect 157.230.45.21', type: 'command' as const },
      { content: '✓ Server verified', type: 'success' as const },
      { content: '✓ Security rules applied', type: 'success' as const },
      { content: '✓ Firewall configured', type: 'success' as const },
      { content: '', type: 'output' as const },
      { content: '$ symplax deploy node-app --ssl', type: 'command' as const },
      { content: '✓ App deployed in 2.3s', type: 'success' as const },
      { content: '✓ SSL certificate issued', type: 'success' as const },
      { content: '✓ Health check passed', type: 'success' as const },
    ],
    // Monitoring & Alerts
    [
      { content: '$ symplax monitor setup', type: 'command' as const },
      { content: '✓ CPU monitoring enabled', type: 'success' as const },
      { content: '✓ Memory alerts configured', type: 'success' as const },
      { content: '✓ Disk threshold set to 85%', type: 'success' as const },
      { content: '', type: 'output' as const },
      { content: '$ symplax uptime --check', type: 'command' as const },
      { content: '✓ Current uptime: 99.98%', type: 'success' as const },
      { content: '✓ Last incident: 23 days ago', type: 'success' as const },
      { content: '✓ SLA protection active', type: 'success' as const },
    ],
    // Auto-Scaling
    [
      { content: '$ symplax autoscale enable --cpu 80', type: 'command' as const },
      { content: '✓ Auto-scaling rules created', type: 'success' as const },
      { content: '✓ Load balancer activated', type: 'success' as const },
      { content: '✓ Metrics aggregation started', type: 'success' as const },
      { content: '', type: 'output' as const },
      { content: '$ symplax status', type: 'command' as const },
      { content: '✓ Nodes: 3 active instances', type: 'success' as const },
      { content: '✓ Traffic: 2.4GB/s balanced', type: 'success' as const },
      { content: '✓ Average latency: 45ms', type: 'success' as const },
    ],
    // Database & Backup
    [
      { content: '$ symplax database setup --postgres', type: 'command' as const },
      { content: '✓ PostgreSQL 15.2 installed', type: 'success' as const },
      { content: '✓ Replication configured', type: 'success' as const },
      { content: '✓ Daily backups enabled', type: 'success' as const },
      { content: '', type: 'output' as const },
      { content: '$ symplax backup schedule', type: 'command' as const },
      { content: '✓ Backup: Daily @ 2:00 UTC', type: 'success' as const },
      { content: '✓ Retention: 30 days', type: 'success' as const },
      { content: '✓ Last backup: 12 hours ago', type: 'success' as const },
    ],
    // Docker Deployment
    [
      { content: '$ symplax docker deploy app.dockerfile', type: 'command' as const },
      { content: '✓ Image built successfully', type: 'success' as const },
      { content: '✓ Container started', type: 'success' as const },
      { content: '✓ Port 3000 exposed', type: 'success' as const },
      { content: '', type: 'output' as const },
      { content: '$ symplax logs --tail 5', type: 'command' as const },
      { content: '✓ Container running smoothly', type: 'success' as const },
      { content: '✓ Memory usage: 245MB', type: 'success' as const },
      { content: '✓ Ready to accept traffic', type: 'success' as const },
    ],
  ];

  const [sequenceIndex, setSequenceIndex] = useState(0);

  useEffect(() => {
    let timeoutId: NodeJS.Timeout;
    const frameId: number = 0;
    let currentLineIndex = 0;
    let charIndex = 0;
    const sequence = sequences[sequenceIndex];

    const startAnimation = () => {
      const newLines: TextLine[] = [];

      const typeNextChar = () => {
        if (currentLineIndex >= sequence.length) {
          // Reset after 12 seconds of display time
          timeoutId = setTimeout(() => {
            currentLineIndex = 0;
            charIndex = 0;
            setLines([]);
            // Move to next sequence
            setSequenceIndex((prev) => (prev + 1) % sequences.length);
            typeNextChar();
          }, 12000);
          return;
        }

        const currentItem = sequence[currentLineIndex];

        if (charIndex < currentItem.content.length) {
          // Typing phase
          const displayText = currentItem.content.slice(0, charIndex + 1);
          newLines.length = 0;


          for (let i = 0; i < currentLineIndex; i++) {
            newLines.push({
              content: sequence[i].content,
              type: sequence[i].type,
              isVisible: true,
              isTyping: false,
              displayText: sequence[i].content,
            });
          }

          // Add current typing line
          newLines.push({
            content: currentItem.content,
            type: currentItem.type,
            isVisible: true,
            isTyping: true,
            displayText,
          });

          setLines(newLines);
          charIndex++;

          // Typing speed: faster for commands, normal for output
          const typingSpeed =
            currentItem.type === 'command' ? 30 : currentItem.type === 'success' ? 40 : 30;
          timeoutId = setTimeout(typeNextChar, typingSpeed);
        } else {
          // Move to next line after a pause
          newLines.length = 0;

          for (let i = 0; i <= currentLineIndex; i++) {
            newLines.push({
              content: sequence[i].content,
              type: sequence[i].type,
              isVisible: true,
              isTyping: false,
              displayText: sequence[i].content,
            });
          }

          setLines(newLines);
          currentLineIndex++;
          charIndex = 0;

          // Pause between lines
          const pauseTime =
            currentItem.content === '' ? 500 : currentItem.type === 'command' ? 1000 : 600;
          timeoutId = setTimeout(typeNextChar, pauseTime);
        }
      };

      typeNextChar();
    };

    startAnimation();

    // Cursor blink effect
    const cursorInterval = setInterval(() => {
      setCursorVisible((prev) => !prev);
    }, 600);

    return () => {
      clearTimeout(timeoutId);
      cancelAnimationFrame(frameId);
      clearInterval(cursorInterval);
    };
  }, [sequenceIndex]);

  return (
    <div className="flex h-screen w-full flex-col items-center justify-center p-6">
      <div className="flex h-full w-full flex-col justify-center">
        {/* Terminal - Fixed height with scroll */}
        <div className="flex h-96 flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white font-mono text-xs shadow-lg">
          {/* Terminal Header */}
          <div
            className="flex items-center justify-between px-5 py-3"
            style={{ backgroundColor: '#E2E8F0' }}
          >
            <div className="flex items-center gap-2">
              <div className="h-3 w-3 rounded-full bg-red-500"></div>
              <div className="h-3 w-3 rounded-full bg-yellow-400"></div>
              <div className="h-3 w-3 rounded-full bg-green-500"></div>
            </div>
            <span className="text-xs font-medium text-gray-400">AUTH - SYMPLAX</span>
          </div>

          {/* Terminal Content - Scrollable */}
          <div className="flex-1 space-y-1.5 overflow-y-auto p-5 pr-2">
            {lines.map((line, idx) => (
              <div
                key={idx}
                className={`transition-opacity duration-200 ${
                  line.isVisible ? 'opacity-100' : 'opacity-0'
                }`}
              >
                {line.content === '' ? (
                  <div className="h-1.5"></div>
                ) : line.type === 'command' ? (
                  <div className="text-gray-700">
                    {line.displayText}
                    {line.isTyping && (
                      <span
                        className={`ml-0.5 inline-block h-4 w-1 bg-gray-700 ${
                          cursorVisible ? 'opacity-100' : 'opacity-0'
                        }`}
                      ></span>
                    )}
                  </div>
                ) : line.type === 'success' ? (
                  <div className="flex items-center gap-1.5 text-emerald-500">
                    <span>✓</span>
                    <span>{line.displayText}</span>
                  </div>
                ) : (
                  <div className="text-gray-600">{line.displayText}</div>
                )}
              </div>
            ))}

            {/* Cursor when idle */}
            {lines.length > 0 && !lines[lines.length - 1]?.isTyping && (
              <div className="mt-3 flex items-center">
                <span className="text-gray-700">$</span>
                <span
                  className={`ml-0.5 inline-block h-4 w-1 bg-gray-700 ${
                    cursorVisible ? 'opacity-100' : 'opacity-0'
                  }`}
                ></span>
              </div>
            )}
          </div>
        </div>

        {/* Footer text and avatars */}
        <div className="mt-8 text-center">
          <p className="mb-6 text-sm font-medium text-gray-500">
            Manage your infrastructure with simplicity
          </p>

          {/* Avatars and Trust Section */}
          <div className="flex items-center justify-center gap-4">
            {/* Avatar Group */}
            <div className="flex -space-x-3">
              {/* Avatar 1 */}
              <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border-2 border-white bg-gradient-to-b from-teal-600 to-teal-700">
                <span className="text-xs font-bold text-white">👨</span>
              </div>
              {/* Avatar 2 */}
              <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border-2 border-white bg-gradient-to-b from-gray-700 to-gray-800">
                <span className="text-xs font-bold text-white">👨</span>
              </div>
              {/* Avatar 3 */}
              <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border-2 border-white bg-gradient-to-b from-amber-700 to-amber-800">
                <span className="text-xs font-bold text-white">👨</span>
              </div>
            </div>

            {/* Trust Text */}
            <div className="text-left">
              <p className="text-sm font-semibold text-gray-900">Trusted by 2,000+</p>
              <p className="text-xs text-gray-400">engineers and dev teams</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
