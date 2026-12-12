"""系统配置管理 - DeepSeek V4 双模型路由。"""
from pydantic_settings import BaseSettings
from pydantic import Field
from typing import Optional


class Settings(BaseSettings):
    """科研选题服务配置。"""

    # 应用基础配置
    APP_NAME: str = "科研选题智能分析Agent"
    APP_VERSION: str = "5.1.0"

    # DeepSeek V4 配置：轻量任务走 Flash，复杂分析和报告走 Pro。
    LLM_PROVIDER: str = Field(default="deepseek", env="LLM_PROVIDER")
    DEEPSEEK_API_KEY: Optional[str] = Field(default=None, env="DEEPSEEK_API_KEY")
    DEEPSEEK_BASE_URL: str = Field(default="https://api.deepseek.com", env="DEEPSEEK_BASE_URL")
    DEEPSEEK_FLASH_MODEL: str = Field(default="deepseek-flash", env="DEEPSEEK_FLASH_MODEL")
    DEEPSEEK_PRO_MODEL: str = Field(default="deepseek-flash", env="DEEPSEEK_PRO_MODEL")
    DEEPSEEK_FLASH_TIMEOUT_SECONDS: int = Field(default=60, env="DEEPSEEK_FLASH_TIMEOUT_SECONDS")
    # Keep the client deadline slightly above the server gateway deadline so
    # callers receive the gateway's structured timeout instead of racing it.
    DEEPSEEK_PRO_TIMEOUT_SECONDS: int = Field(default=330, env="DEEPSEEK_PRO_TIMEOUT_SECONDS")
    DEEPSEEK_PRO_REASONING_RESERVE_TOKENS: int = Field(
        default=4096, env="DEEPSEEK_PRO_REASONING_RESERVE_TOKENS"
    )
    DEEPSEEK_MAX_OUTPUT_TOKENS: int = Field(default=384000, env="DEEPSEEK_MAX_OUTPUT_TOKENS")
    # Model calls in flight at once (independent analysis modules run together). The managed
    # adapter may set LLM_MAX_CONCURRENT itself; this is the standalone default.
    LLM_MAX_CONCURRENT: int = Field(default=4, env="LLM_MAX_CONCURRENT")

    # PubMed NCBI API Key（可选，有key时频率限制从3次/秒提升到10次/秒）
    NCBI_API_KEY: Optional[str] = Field(default=None, env="NCBI_API_KEY")

    # The OpenAI SDK retry loop is disabled below; this is the one bounded
    # retry budget for transient provider failures.
    LLM_MAX_RETRIES: int = Field(default=2, env="LLM_MAX_RETRIES")
    LLM_TEMPERATURE: float = 0.3  # 稍微提高温度以获得更深入的分析
    LLM_MAX_TOKENS: int = 4000

    # 检索配置
    PUBMED_MAX_CONCURRENT: int = 3  # PubMed并发请求数限制
    # A throttled or failed PubMed sub-query is retried in rounds, waiting
    # BACKOFF, then 2x, ... between rounds, and every round plus the first pass
    # fits inside one wall-clock budget. NCBI allows 3 requests/s without a key
    # and 10 with one; a burst above that answers 429, which used to read as
    # "no hits". Whatever is still throttled when the budget ends is recorded
    # on the job, never dropped.
    PUBMED_RETRY_ROUNDS: int = Field(default=2, env="PUBMED_RETRY_ROUNDS")
    PUBMED_RETRY_BACKOFF_SECONDS: float = Field(default=10.0, env="PUBMED_RETRY_BACKOFF_SECONDS")
    PUBMED_SEARCH_BUDGET_SECONDS: float = Field(default=240.0, env="PUBMED_SEARCH_BUDGET_SECONDS")
    # A module may consume both bounded Pro attempts plus parsing/chart time.
    # This outer deadline must not race the inner model deadline.
    MODULE_TIMEOUT_SECONDS: int = Field(default=700, env="MODULE_TIMEOUT_SECONDS")
    # Whole managed job: when it passes, the job ends as ``job_deadline_exceeded`` with what was
    # produced so far. Below the managed adapter's own wall clock (3 h) and below the 90 minutes
    # the capability's skill waits for a job.
    JOB_DEADLINE_SECONDS: int = Field(default=4800, env="JOB_DEADLINE_SECONDS")
    # One judge call (study design, relevance): a failure of the call itself is retried this many
    # times in all, waiting BACKOFF, then 2x, ... between tries. A judge that answers "no verdict"
    # has answered and is not asked again.
    JUDGE_CALL_ATTEMPTS: int = Field(default=2, env="JUDGE_CALL_ATTEMPTS")
    JUDGE_RETRY_BACKOFF_SECONDS: float = Field(default=0.5, env="JUDGE_RETRY_BACKOFF_SECONDS")

    class Config:
        env_file = ".env"
        case_sensitive = True
        extra = "allow"  # 允许额外的配置项


# 全局配置实例
settings = Settings()

