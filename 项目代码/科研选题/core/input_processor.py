"""
输入预处理模块 V5.0
输入校验（空、过短、无文字）与文本清洗；意图与相关性由模型读取，不由词表判断。
"""
import re
import logging
from typing import Dict, List, Optional
from models.schemas import PreprocessedInput

logger = logging.getLogger(__name__)


class InputValidationError(Exception):
    """输入校验错误 - 携带用户友好的提示信息"""

    def __init__(self, message: str, suggestions: List[str] = None):
        self.message = message
        self.suggestions = suggestions or []
        super().__init__(self.message)


class InputValidator:
    """输入校验器 - 前置守门"""

    def validate(self, raw_input: str) -> Optional[InputValidationError]:
        """
        校验用户输入，返回None表示通过，返回Error表示不通过

        Returns:
            None if valid, InputValidationError if invalid
        """
        # 1. 空输入检查
        stripped = raw_input.strip() if raw_input else ""
        if not stripped:
            return InputValidationError(
                "输入内容为空，请输入您想要分析的医学科研问题。",
                suggestions=[
                    "示例：利妥昔单抗治疗膜性肾病的疗效与安全性",
                    "示例：PD-1抑制剂联合化疗在非小细胞肺癌中的研究进展",
                    "示例：肠道菌群与阿尔茨海默病的关系",
                ]
            )

        # 2. 过短输入检查
        # 去掉空格和标点后的有效字符数
        effective_chars = re.sub(r'[\s\W]', '', stripped)
        if len(effective_chars) < 2:
            return InputValidationError(
                f"输入内容过短，请输入您的课题方向或关键词。",
                suggestions=[
                    "示例：长新冠、甲硝唑片、CAR-T疗法",
                    "示例：二甲双胍对2型糖尿病患者心血管预后的影响",
                ]
            )

        # 3. 纯数字/纯符号检查
        if re.match(r'^[\d\s\W]+$', stripped):
            return InputValidationError(
                "输入内容不包含有效的文字信息，请输入医学科研相关的问题。",
                suggestions=[
                    "请用自然语言描述您的研究兴趣或科研问题",
                ]
            )

        # What the question is about, and whether it is a research question, is the
        # model's reading (the query-understanding call); the text is data to it, so no
        # word list refuses it here.
        return None  # 校验通过


class InputPreprocessor:
    """输入预处理器 V5.0 - 增加前置校验"""

    def __init__(self):
        self.validator = InputValidator()

    def validate(self, raw_input: str) -> Optional[InputValidationError]:
        """
        前置校验（在process之前调用）

        Returns:
            None if valid, InputValidationError if invalid
        """
        return self.validator.validate(raw_input)

    def process(self, raw_input: str) -> PreprocessedInput:
        """
        输入预处理主流程

        Args:
            raw_input: 用户原始输入

        Returns:
            PreprocessedInput: 预处理后的输入对象
        """
        # Step 1: 基础清洗
        cleaned = self._clean_text(raw_input)

        # Step 2: 语言检测
        language = self._detect_language(cleaned)

        # Step 3: 长度归一化
        normalized = self._normalize_length(cleaned)

        # Step 4: 特殊字符处理
        sanitized = self._sanitize_special_chars(normalized)

        # 计算词数（简单按空格分割，中文按字符）
        word_count = len(sanitized.split()) if language == 'en' else len(sanitized)

        return PreprocessedInput(
            original=raw_input,
            cleaned=sanitized,
            language=language,
            char_count=len(sanitized),
            word_count=word_count,
        )

    def _clean_text(self, text: str) -> str:
        """清洗文本：去除多余空白、统一编码"""
        text = re.sub(r'\s+', ' ', text)
        text = text.strip()
        return text

    def _detect_language(self, text: str) -> str:
        """检测主要语言"""
        chinese_chars = len(re.findall(r'[\u4e00-\u9fff]', text))
        total_chars = len(text.replace(' ', ''))
        if total_chars == 0:
            return 'unknown'
        chinese_ratio = chinese_chars / total_chars
        return 'zh' if chinese_ratio > 0.3 else 'en'

    def _normalize_length(self, text: str, max_length: int = 5000) -> str:
        """长度归一化：超长输入截断"""
        if len(text) > max_length:
            return text[:max_length] + "..."
        return text

    def _sanitize_special_chars(self, text: str) -> str:
        """特殊字符处理"""
        text = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', '', text)
        return text
