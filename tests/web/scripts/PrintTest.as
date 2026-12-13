package
{
	import flash.display.Sprite;
	import flash.events.MouseEvent;
	import flash.geom.Rectangle;
	import flash.printing.PrintJob;
	import flash.printing.PrintJobOptions;
	import flash.text.TextField;
	import flash.text.TextFormat;

	public class PrintTest extends Sprite
	{
		public function PrintTest()
		{
			graphics.beginFill(0x17355c);
			graphics.drawRect(0, 0, 320, 80);
			graphics.endFill();
			label(this, "Print two pages", 65, 20, 24, 0xffffff);
			buttonMode = true;
			mouseChildren = false;
			stage.addEventListener(MouseEvent.CLICK, print);
			var job:PrintJob = new PrintJob();
			trace("ready", PrintJob.isSupported, job.start());
			try
			{
				job.addPage(this);
			}
			catch (error:Error)
			{
				trace("inactive", error.errorID);
			}
		}

		private function label(s:Sprite, text:String, x:int, y:int, size:int, color:uint):TextField
		{
			var field:TextField = new TextField();
			field.defaultTextFormat = new TextFormat("_sans", size, color, true);
			field.x = x;
			field.y = y;
			field.width = 480;
			field.height = 60;
			field.text = text;
			field.selectable = false;
			s.addChild(field);
			return field;
		}

		private function print(event:MouseEvent):void
		{
			var job:PrintJob = new PrintJob();
			if (!job.start())
			{
				return;
			}
			try
			{
				new PrintJob().start();
			}
			catch (error:Error)
			{
				trace("another", error.errorID);
			}
			trace(job.orientation, job.pageWidth, job.pageHeight, job.paperWidth, job.paperHeight);
			var page:Sprite = new Sprite();
			page.graphics.beginFill(0x17355c);
			page.graphics.drawRect(0, 0, 480, 90);
			page.graphics.endFill();
			var title:TextField = label(page, "swf2es   /   Page one", 25, 30, 28, 0xffffff);
			label(page, "This square is one inch wide at 100%.", 25, 130, 18, 0x17355c);
			page.graphics.beginFill(0x267ae7);
			page.graphics.drawRect(25, 170, 72, 72);
			page.graphics.endFill();
			job.addPage(page);

			title.text = "swf2es   /   Page two";
			page.graphics.clear();
			page.graphics.beginFill(0x008060);
			page.graphics.drawRect(10, 10, 480, 90);
			page.graphics.endFill();
			page.graphics.beginFill(0xff0000, 0.5);
			page.graphics.drawRect(25, 170, 72, 72);
			page.graphics.endFill();
			job.addPage(page, new Rectangle(10, 10, 480, 260), new PrintJobOptions(true));
			job.send();
			job.send();
			trace("sent");
		}
	}
}
