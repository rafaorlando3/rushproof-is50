/// SCO issue analysis process for Sam's short-stock decision (see RushProof.ShortageDecision).
/// Routed by Queue Issue Analysis when an issue carries processName = "RushProof.BP.ShortageAnalysis".
Class RushProof.BP.ShortageAnalysis Extends Ens.BusinessProcessBPL
{

XData BPL [ XMLNamespace = "http://www.intersystems.com/bpl" ]
{
<process language='objectscript' request='SC.Core.BP.Message.IssueAnalysisRequest' response='Ens.Response' contextsuperclass='SC.Core.BP.IssueContext'>
<sequence>
<code name='Fill analysis'>
<![CDATA[ $$$ThrowOnError(##class(RushProof.ShortageDecision).Fill(context, request)) ]]>
</code>
</sequence>
</process>
}

}
