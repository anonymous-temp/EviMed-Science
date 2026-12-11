"""Records as the two parsers produce them, and the design the judge stage settles for a verdict."""

import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

from services.internal_db_service import _map_record
from services.pubmed_service import PubMedSearchService
from services.study_design import resolve_designs


def pubmed_xml(pmid="1", title="t", abstract="a", types=(), mesh=("Humans",)):
    kinds = "".join(f"<PublicationType>{escape(kind)}</PublicationType>" for kind in types)
    descriptors = "".join(f"<MeshHeading><DescriptorName>{escape(term)}</DescriptorName></MeshHeading>" for term in mesh)
    return (
        "<PubmedArticle><MedlineCitation><PMID>%s</PMID><Article><Journal><Title>J</Title></Journal>"
        "<ArticleTitle>%s</ArticleTitle><Abstract><AbstractText>%s</AbstractText></Abstract>"
        "<PublicationTypeList>%s</PublicationTypeList></Article><MeshHeadingList>%s</MeshHeadingList>"
        "</MedlineCitation></PubmedArticle>" % (pmid, escape(title), escape(abstract), kinds, descriptors)
    )


def pubmed_record(**kwargs):
    return PubMedSearchService()._parse_article(ET.fromstring(pubmed_xml(**kwargs)))


def internal_record(design="", title="t", abstract="a", **extra):
    return _map_record({"id": "1", "title": title, "abstract": abstract, "studyDesign": design, **extra}, 0)


def settled_design(record, verdict):
    """The design of ``record`` once the judge stage has seen ``verdict`` (None: no verdict)."""
    resolve_designs([record], ask=lambda site, payload: verdict)
    return record.study_design
