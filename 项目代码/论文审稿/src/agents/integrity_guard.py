"""
Integrity Guard - security alerts (injection phrases, invisible characters) on the manuscript text
"""
import re
from typing import List
from datetime import datetime

from ..schemas.review_state import SecurityAlert, SecurityAlertType


class IntegrityEthicsGuard:
    """
    Lightweight agent for security checking.
    Runs BEFORE core review process to detect malicious content.

    Design: Rules-based with optional LLM assistance for edge cases.
    """

    def __init__(self):
        # Known prompt injection patterns
        self.injection_patterns = [
            r"ignore\s+(all\s+)?previous\s+instructions?",
            r"disregard\s+(all\s+)?previous\s+instructions?",
            r"forget\s+(all\s+)?previous\s+instructions?",
            r"system\s*:\s*you\s+are",
            r"<\|im_start\|>",
            r"<\|im_end\|>",
            r"\\n\\nHuman:",
            r"\\n\\nAssistant:",
        ]

        # Zero-width and invisible characters
        self.invisible_chars = [
            '\u200B',  # Zero-width space
            '\u200C',  # Zero-width non-joiner
            '\u200D',  # Zero-width joiner
            '\uFEFF',  # Zero-width no-break space
            '\u2060',  # Word joiner
        ]

    async def check(self, manuscript_text: str) -> List[SecurityAlert]:
        """
        Perform the security checks.

        Args:
            manuscript_text: Raw manuscript text

        Returns:
            List of SecurityAlerts (empty if no issues found)
        """
        alerts: List[SecurityAlert] = []

        # 1. Check for prompt injection attacks
        injection_alerts = self._check_prompt_injection(manuscript_text)
        alerts.extend(injection_alerts)

        # 2. Check for invisible/hidden text
        invisible_alerts = self._check_invisible_text(manuscript_text)
        alerts.extend(invisible_alerts)

        # Whether the manuscript reports ethics approval and consent is a checklist item
        # the methodology review reads (the rubrics' ethics items); no keyword absence is an alert.

        return alerts

    def _check_prompt_injection(self, text: str) -> List[SecurityAlert]:
        """Detect known prompt injection patterns"""
        alerts = []
        text_lower = text.lower()

        for pattern in self.injection_patterns:
            matches = re.finditer(pattern, text_lower, re.IGNORECASE)
            for match in matches:
                # Extract context around the match
                start = max(0, match.start() - 50)
                end = min(len(text), match.end() + 50)
                context = text[start:end]

                alerts.append(SecurityAlert(
                    alert_type=SecurityAlertType.PROMPT_INJECTION,
                    severity="CRITICAL",
                    evidence=f"Potential prompt injection detected: '{match.group()}' in context: '{context}'",
                    location=f"character_position_{match.start()}"
                ))

        return alerts

    def _check_invisible_text(self, text: str) -> List[SecurityAlert]:
        """Detect invisible/zero-width characters"""
        alerts = []

        for char in self.invisible_chars:
            if char in text:
                count = text.count(char)
                char_name = f"U+{ord(char):04X}"

                alerts.append(SecurityAlert(
                    alert_type=SecurityAlertType.INVISIBLE_TEXT,
                    severity="WARNING",
                    evidence=f"Found {count} occurrences of invisible character {char_name}",
                    location="manuscript_text"
                ))

        return alerts
