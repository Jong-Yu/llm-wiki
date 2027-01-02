"""AI가 쓴 주제별 위키를 저장하는 입력 계약이다. 모르는 항목은 거부한다."""

from typing import Annotated, Literal
from pydantic import Field, model_validator

from core.api.schemas import Model

Text = Annotated[str, Field(min_length=1, max_length=8000)]
Name = Annotated[str, Field(min_length=1, max_length=400)]
Section = Annotated[str, Field(pattern=r"^D[1-9][0-9]{0,5}-[1-9][0-9]{0,6}$")]
Key = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9-]{0,79}$")]
Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class Cite(Model):
    section: Section
    quote: Name


class Fact(Model):
    id: Name
    heading: Name
    text: Text
    cites: list[Cite] = Field(min_length=1, max_length=50)


class CitedText(Cite):
    text: Text


class Conflict(Model):
    question: Text
    sides: list[CitedText] = Field(min_length=2, max_length=20)


class Interpretation(Model):
    text: Text
    based_on: list[Name] = Field(min_length=1, max_length=50)


class Relation(Model):
    fact: Name
    subject: str = Field(min_length=1, max_length=120)
    predicate: str = Field(min_length=1, max_length=40)
    object: str = Field(min_length=1, max_length=120)
    condition: str = Field(max_length=2000)


class Link(Model):
    topic: Key
    why: Text


class Page(Model):
    aliases: list[Name] = Field(max_length=200)
    facts: list[Fact] = Field(max_length=2000)
    conflicts: list[Conflict] = Field(max_length=500)
    undecided: list[CitedText] = Field(max_length=500)
    interpretations: list[Interpretation] = Field(max_length=500)
    links: list[Link] = Field(max_length=200)
    # 관계를 모르는 이전 앱이 올린 위키도 받는다.
    relations: list[Relation] = Field(default_factory=list, max_length=20000)


class Topic(Model):
    key: Key
    title: Name
    scope: Text
    aliases: list[Name] = Field(max_length=200)
    sections: list[Section] = Field(max_length=5000)


class Skipped(Model):
    section: Section
    reason: Text


class Plan(Model):
    topics: list[Topic] = Field(min_length=1, max_length=2000)
    skipped: list[Skipped] = Field(max_length=20000)


class Term(Model):
    name: Name
    others: list[Name] = Field(max_length=200)
    meaning: Text
    use: Text
    cites: list[Cite] = Field(max_length=50)
    question: str = Field(max_length=2000)
    maybe_same: list[Name] = Field(default_factory=list, max_length=2)
    decided: bool


class Source(Model):
    document: Name
    label: Name
    sha256: Digest


class Document(Model):
    id: int = Field(ge=1, le=999999)
    document: Name
    revision: Digest


class Wiki(Model):
    documents: list[Document] = Field(min_length=1, max_length=2000)
    plan: Plan
    pages: dict[Key, Page]
    glossary: list[Term] = Field(max_length=5000)
    sources: dict[Section, Source]


class AnswerNames(Model):
    profile: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    names: list[Name] = Field(min_length=2, max_length=2)
    answer: Literal["same", "different", "explained", "unknown"] | None
    note: str | None = Field(None, max_length=1000)

    @model_validator(mode="after")
    def note_only_explains(self):
        if (self.answer == "explained") != bool(self.note and self.note.strip()):
            raise ValueError("Only an explanation carries a note")
        return self


class PublishTopics(Model):
    profile: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    expected_revision: Digest | None
    wiki: Wiki
