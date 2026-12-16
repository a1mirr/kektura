Dim shell, line, i, arg
Set shell = CreateObject("WScript.Shell")
For i = 0 To WScript.Arguments.Count - 1
  arg = WScript.Arguments(i)
  If InStr(arg, " ") > 0 Then arg = Chr(34) & arg & Chr(34)
  line = line & " " & arg
Next
WScript.Quit shell.Run(Trim(line), 0, True)
